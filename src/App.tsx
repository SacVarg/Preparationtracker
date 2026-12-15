import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import {
  onAuthStateChanged, signInWithPopup, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, createUserWithEmailAndPassword, sendEmailVerification
} from 'firebase/auth';
import {
  collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'firebase/firestore';
import { auth, db, googleProvider, configured } from './lib/firebase';
import defaultCurriculum from '../seed/curriculum.json';
import {
  buildUserStats, calculateStreak, completionPercent, evaluateMilestone, getUpNext, hoursLoggedThisWeek,
  moduleTimelineStatus, projectFinishDate, topicStatusCounts, type ProgressEntry, type Status, type Topic, type Track
} from './lib/progress';
import type { User } from 'firebase/auth';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  BookOpen, CalendarDays, ChartNoAxesCombined, Users, ShieldCheck, LogOut,
  Search, Flame, Clock3, CheckCircle2, Circle, CircleDot, Moon, Sun, UserRound
} from 'lucide-react';

type Profile = { name: string; email: string; role: 'ADMIN' | 'USER'; active: boolean; targetRole?: string };
type CurriculumTopic = Topic & { resourceLinks?: Array<string | { title?: string; url: string }>; problemsSolved?: number; isCustom?: boolean };
type CurriculumModule = { id: string; title: string; estimatedHours: number; orderIndex?: number; topics: CurriculumTopic[] };
type CurriculumTrack = Omit<Track, 'modules'> & { modules: CurriculumModule[]; slug: string; description?: string; icon?: string; isCore: boolean; isArchived: boolean; milestones?: Array<{ id: string; title: string; requiredTopicIds?: string[] }> };
type Activity = { id: string; type: string; refId: string; message: string; createdAt?: { toDate?: () => Date } | string; hours?: number };
type Settings = { visibility?: 'FULL' | 'ANONYMIZED'; defaultPlans?: Record<string, { plannedStartDate?: string; plannedEndDate?: string }> };

const today = () => new Date().toISOString().slice(0, 10);
const messageForError = (error: unknown) => {
  const code = (error as { code?: string })?.code ?? '';
  if (code.includes('resource-exhausted')) return 'The free Firebase daily usage limit may have been reached. Your changes may not have synced. Please try again later.';
  if (code.includes('permission-denied')) return 'You do not have permission for this action. Check that your invitation and account are active.';
  return (error as Error)?.message ?? 'Something went wrong. Please try again.';
};
const statusLabel = (status: Status) => status === 'NOT_STARTED' ? 'Pending' : status === 'IN_PROGRESS' ? 'In progress' : 'Completed';
const allProgress = (byTrack: Record<string, Record<string, ProgressEntry>>) => Object.assign({}, ...Object.values(byTrack));

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [tracks, setTracks] = useState<CurriculumTrack[]>([]);
  const [progressByTrack, setProgressByTrack] = useState<Record<string, Record<string, ProgressEntry>>>({});
  const [activity, setActivity] = useState<Activity[]>([]);
  const [settings, setSettings] = useState<Settings>({ visibility: 'FULL', defaultPlans: {} });
  const [plans, setPlans] = useState<Record<string, { plannedStartDate?: string; plannedEndDate?: string }>>({});
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [register, setRegister] = useState(false);
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dark, setDark] = useState(false);

  const loadWorkspace = useCallback(async (uid: string) => {
    const [trackSnapshot, settingsSnapshot, plansSnapshot, activitySnapshot] = await Promise.all([
      getDocs(collection(db, 'tracks')),
      getDoc(doc(db, 'settings', 'app')),
      getDoc(doc(db, 'plans', uid)),
      getDocs(query(collection(db, 'users', uid, 'activity'), orderBy('createdAt', 'desc'), limit(20)))
    ]);
    const loadedTracks = trackSnapshot.docs
      .map(item => ({ id: item.id, ...item.data() } as CurriculumTrack))
      .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
    const progressSnapshots = await Promise.all(loadedTracks.map(track =>
      getDoc(doc(db, 'users', uid, 'progress', track.id))
    ));
    const loadedProgress = Object.fromEntries(progressSnapshots.map((snapshot, index) => [
      loadedTracks[index].id, snapshot.exists() ? snapshot.data() as Record<string, ProgressEntry> : {}
    ]));
    setTracks(loadedTracks);
    setProgressByTrack(loadedProgress);
    setSettings(settingsSnapshot.exists() ? settingsSnapshot.data() as Settings : { visibility: 'FULL', defaultPlans: {} });
    setPlans(plansSnapshot.exists() ? plansSnapshot.data() as typeof plans : {});
    setActivity(activitySnapshot.docs.map(item => ({ id: item.id, ...item.data() } as Activity))
      .sort((a, b) => activityTime(b) - activityTime(a)).slice(0, 20));
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async currentUser => {
      setLoading(true);
      setUser(currentUser);
      setProfile(null);
      if (!currentUser) {
        setProgressByTrack({});
        setActivity([]);
        setLoading(false);
        return;
      }
      try {
        let profileSnapshot = await getDoc(doc(db, 'users', currentUser.uid));
        if (!profileSnapshot.exists() && currentUser.email && currentUser.emailVerified) {
          const [inviteSnapshot, adminSnapshot] = await Promise.all([
            getDoc(doc(db, 'invites', currentUser.email.toLowerCase())),
            getDoc(doc(db, 'admins', currentUser.uid))
          ]);
          const invited = inviteSnapshot.exists() && inviteSnapshot.data().active === true;
          const bootstrappedAdmin = adminSnapshot.exists();
          if (invited || bootstrappedAdmin) {
            const displayName = currentUser.displayName || (invited ? inviteSnapshot.data().name : '') || currentUser.email;
            await setDoc(doc(db, 'users', currentUser.uid), {
              name: displayName, email: currentUser.email, role: bootstrappedAdmin ? 'ADMIN' : 'USER',
              active: true, targetRole: 'BACKEND', createdAt: serverTimestamp()
            });
            await setDoc(doc(db, 'publicProfiles', currentUser.uid), {
              displayName, initials: displayName.split(' ').map((part: string) => part[0]).join('').slice(0, 2).toUpperCase()
            });
            profileSnapshot = await getDoc(doc(db, 'users', currentUser.uid));
          } else {
            setError('This email is not on the active invite list. Ask your cohort administrator for an invitation.');
          }
        }
        if (profileSnapshot.exists()) {
          const data = profileSnapshot.data() as Profile;
          setProfile(data);
          if (data.active) await loadWorkspace(currentUser.uid);
        }
      } catch (loadError) {
        setError(messageForError(loadError));
      } finally {
        setLoading(false);
      }
    });
    return unsubscribe;
  }, [loadWorkspace]);

  const saveTopic = useCallback(async (
    trackId: string, topic: CurriculumTopic, status: Status, notes: string, hoursSpent: number
  ) => {
    if (!user) return;
    const currentTrackProgress = progressByTrack[trackId] ?? {};
    const previous = currentTrackProgress[topic.id];
    const now = today();
    const safeHours = Number.isFinite(hoursSpent) ? Math.max(0, Math.min(100000, hoursSpent)) : 0;
    const nextEntry: ProgressEntry = {
      status, notes: notes.slice(0, 4000), hoursSpent: safeHours,
      startedAt: previous?.startedAt ?? (status !== 'NOT_STARTED' ? now : null),
      completedAt: status === 'COMPLETED' ? previous?.completedAt ?? now : null,
      updatedAt: now
    };
    const nextTrackProgress = { ...currentTrackProgress, [topic.id]: nextEntry };
    const nextByTrack = { ...progressByTrack, [trackId]: nextTrackProgress };
    const allDates = [...new Set([...activity.map(item => activityDate(item)).filter(Boolean), now])];
    const stats = {
      ...buildUserStats(tracks, nextByTrack, allDates, now),
      achievedMilestones: tracks.flatMap(track => (track.milestones ?? []).filter(milestone => evaluateMilestone(milestone.requiredTopicIds ?? [], nextByTrack[track.id] ?? {}) === 'ACHIEVED').map(milestone => milestone.id))
    };
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', user.uid, 'progress', trackId), { [topic.id]: nextEntry }, { merge: true });
    const activityRef = doc(collection(db, 'users', user.uid, 'activity'));
    const deltaHours = Math.max(0, safeHours - (previous?.hoursSpent ?? 0));
    batch.set(activityRef, {
      type: status === 'COMPLETED' ? 'TOPIC_COMPLETED' : 'PROGRESS_UPDATED',
      refId: topic.id,
      message: status === 'COMPLETED' ? `Completed ${topic.title}` : `Updated ${topic.title}`,
      createdAt: serverTimestamp(),
      ...(deltaHours > 0 ? { hours: deltaHours } : {})
    });
    batch.set(doc(db, 'userStats', user.uid), stats, { merge: true });
    try {
      await batch.commit();
      setProgressByTrack(nextByTrack);
      setActivity(items => [{ id: activityRef.id, type: status === 'COMPLETED' ? 'TOPIC_COMPLETED' : 'PROGRESS_UPDATED',
        refId: topic.id, message: status === 'COMPLETED' ? `Completed ${topic.title}` : `Updated ${topic.title}`,
        createdAt: new Date().toISOString(), hours: deltaHours }, ...items].slice(0, 20));
      setError('');
    } catch (saveError) {
      setError(messageForError(saveError));
      throw saveError;
    }
  }, [user, progressByTrack, activity, tracks]);

  const saveProfile = async (name: string, targetRole: string) => {
    if (!user) return;
    const safeName = name.trim().slice(0, 100);
    const safeTarget = targetRole.trim().slice(0, 50);
    if (!safeName) { setError('Display name cannot be empty.'); return; }
    try {
      await updateDoc(doc(db, 'users', user.uid), { name: safeName, targetRole: safeTarget });
      await setDoc(doc(db, 'publicProfiles', user.uid), {
        displayName: safeName, initials: safeName.split(' ').map(part => part[0]).join('').slice(0, 2).toUpperCase()
      }, { merge: true });
      setProfile(current => current ? { ...current, name: safeName, targetRole: safeTarget } : current);
      setError('');
    } catch (error) { setError(messageForError(error)); }
  };

  const savePlan = async (trackId: string, plannedStartDate: string, plannedEndDate: string) => {
    if (!user) return;
    if (plannedStartDate && plannedEndDate && plannedEndDate < plannedStartDate) {
      setError('The planned end date must be on or after the start date.');
      return;
    }
    const next = { ...plans, [trackId]: { plannedStartDate, plannedEndDate } };
    try {
      await setDoc(doc(db, 'plans', user.uid), next, { merge: true });
      setPlans(next);
      setError('');
    } catch (saveError) { setError(messageForError(saveError)); }
  };

  if (loading) return <main className="min-h-screen grid place-items-center">Loading tracker…</main>;
  if (!configured) return <main className="min-h-screen grid place-items-center p-6"><section className="panel max-w-lg"><h1 className="text-2xl font-bold">Backend Preparation Tracker</h1><p className="muted mt-3">Firebase is not configured. Copy .env.example to .env.local, fill in the Firebase web app values, then run the emulator for local development.</p></section></main>;
  if (!user || !profile) return <AuthScreen email={email} setEmail={setEmail} password={password} setPassword={setPassword}
    register={register} setRegister={setRegister} fullName={fullName} setFullName={setFullName} error={error} setError={setError}/>;
  if (!profile.active) return <main className="p-10">This account is inactive. Contact your administrator.</main>;

  const mergedProgress = allProgress(progressByTrack);
  const nav = [
    ['/', 'Dashboard', ChartNoAxesCombined], ['/curriculum', 'Curriculum', BookOpen],
    ['/timeline', 'Timeline', CalendarDays], ['/cohort', 'Cohort', Users], ['/profile', 'Profile', UserRound]
  ] as const;
  return <main className={dark ? 'dark min-h-screen bg-slate-950 text-slate-100' : 'min-h-screen bg-slate-50 text-slate-900'}>
    <header className="bg-slate-900 text-white p-4 sm:p-5"><div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
      <div><b className="text-xl">BackendTrack</b><p className="text-xs text-slate-300">Your path to backend engineering</p></div>
      <div className="flex items-center gap-3"><span className="hidden sm:block text-sm text-slate-300">{profile.name}</span>
        <button aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => setDark(value => !value)}>{dark ? <Sun/> : <Moon/>}</button>
        <button aria-label="Sign out" onClick={() => signOut(auth)}><LogOut/></button>
      </div>
    </div></header>
    <div className="max-w-6xl mx-auto p-4 sm:p-6">
      <nav aria-label="Main navigation" className="flex gap-2 flex-wrap mb-6">{nav.map(([path, label, Icon]) =>
        <NavLink key={path} to={path} end={path === '/'} className={({ isActive }) =>
          `rounded-lg px-3 py-2 flex gap-2 items-center text-sm ${isActive ? 'bg-blue-600 text-white' : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700'}`}>
          <Icon size={16}/>{label}
        </NavLink>)}{profile.role === 'ADMIN' && <NavLink to="/admin" className="rounded-lg px-3 py-2 flex gap-2 items-center text-sm bg-white dark:bg-slate-800 border"><ShieldCheck size={16}/>Admin</NavLink>}</nav>
      {error && <div role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm dark:bg-amber-950 dark:text-amber-100">{error}</div>}
      <Routes>
        <Route path="/" element={<Dashboard tracks={tracks.filter(track => !track.isArchived)} progress={mergedProgress} activity={activity}/>}/>
        <Route path="/curriculum" element={<Curriculum tracks={tracks.filter(track => !track.isArchived)} progressByTrack={progressByTrack} saveTopic={saveTopic}/>}/>
        <Route path="/timeline" element={<Timeline tracks={tracks.filter(track => !track.isArchived)} progressByTrack={progressByTrack} plans={plans} defaults={settings.defaultPlans ?? {}} activity={activity} savePlan={savePlan}/>}/>
        <Route path="/cohort" element={<Cohort uid={user.uid} visibility={settings.visibility ?? 'FULL'} tracks={tracks.filter(track => !track.isArchived)}/>}/>
        <Route path="/profile" element={<ProfilePage profile={profile} onSave={saveProfile}/>}/>
        <Route path="/admin" element={profile.role === 'ADMIN' ? <Admin uid={user.uid} tracks={tracks} setTracks={setTracks} settings={settings} setSettings={setSettings}/> : <p>Admin access required.</p>}/>
      </Routes>
    </div>
  </main>;
}

function activityTime(item: Activity): number {
  if (typeof item.createdAt === 'string') return new Date(item.createdAt).getTime();
  return item.createdAt?.toDate?.().getTime() ?? 0;
}
function activityDate(item: Activity): string {
  const time = activityTime(item);
  return time ? new Date(time).toISOString().slice(0, 10) : '';
}

function ProfilePage({ profile, onSave }: { profile: Profile; onSave: (name: string, targetRole: string) => Promise<void> }) {
  const [name, setName] = useState(profile.name);
  const [targetRole, setTargetRole] = useState(profile.targetRole ?? 'BACKEND');
  useEffect(() => { setName(profile.name); setTargetRole(profile.targetRole ?? 'BACKEND'); }, [profile.name, profile.targetRole]);
  return <><h1 className="text-3xl font-bold mb-5">Profile</h1><section className="panel max-w-xl">
    <label className="block text-sm">Display name<input className="block w-full border rounded-lg p-2 mt-1 bg-transparent" value={name} maxLength={100} onChange={event => setName(event.target.value)}/></label>
    <label className="block text-sm mt-4">Email address<input className="block w-full border rounded-lg p-2 mt-1 bg-slate-100 dark:bg-slate-800" value={profile.email} disabled/></label>
    <label className="block text-sm mt-4">Target role<input className="block w-full border rounded-lg p-2 mt-1 bg-transparent" value={targetRole} maxLength={50} onChange={event => setTargetRole(event.target.value)} placeholder="Backend Engineer"/></label>
    <button className="bg-blue-600 text-white rounded-lg px-4 py-2 mt-4" onClick={() => void onSave(name, targetRole)}>Save profile</button>
  </section></>;
}

function AuthScreen(props: {
  email: string; setEmail: (value: string) => void; password: string; setPassword: (value: string) => void;
  register: boolean; setRegister: (value: boolean) => void; fullName: string; setFullName: (value: string) => void;
  error: string; setError: (value: string) => void;
}) {
  const submit = async () => {
    try {
      if (props.register) {
        const result = await createUserWithEmailAndPassword(auth, props.email.trim(), props.password);
        await sendEmailVerification(result.user);
        props.setError('Verification email sent. Verify your email, then sign in.');
      } else await signInWithEmailAndPassword(auth, props.email.trim(), props.password);
    } catch (error) { props.setError(messageForError(error)); }
  };
  return <main className="min-h-screen grid place-items-center p-6"><section className="panel w-full max-w-md">
    <h1 className="text-3xl font-bold">BackendTrack</h1><p className="muted my-3">Your path to backend engineering.</p>
    {props.register && <input className="w-full border rounded-lg p-3 mb-3" aria-label="Full name" placeholder="Full name" value={props.fullName} onChange={event => props.setFullName(event.target.value)}/>}
    <input className="w-full border rounded-lg p-3 mb-3" aria-label="Email" type="email" placeholder="Email" value={props.email} onChange={event => props.setEmail(event.target.value)}/>
    <input className="w-full border rounded-lg p-3 mb-3" aria-label="Password" type="password" placeholder="Password" value={props.password} onChange={event => props.setPassword(event.target.value)}/>
    {props.error && <p role="alert" className="text-red-600 text-sm mb-2">{props.error}</p>}
    <button className="w-full bg-blue-600 text-white p-3 rounded-lg" onClick={() => void submit()}>{props.register ? 'Create invited account' : 'Sign in'}</button>
    <button className="w-full border rounded-lg p-3 mt-2" onClick={() => signInWithPopup(auth, googleProvider).catch(error => props.setError(messageForError(error)))}>Continue with Google</button>
    <div className="flex justify-between mt-3 text-sm"><button className="text-blue-600" onClick={() => props.setRegister(!props.register)}>{props.register ? 'Back to sign in' : 'Create account'}</button>
      <button className="text-blue-600" onClick={() => sendPasswordResetEmail(auth, props.email.trim()).catch(error => props.setError(messageForError(error)))}>Forgot password?</button></div>
  </section></main>;
}

function Dashboard({ tracks, progress, activity }: { tracks: CurriculumTrack[]; progress: Record<string, ProgressEntry>; activity: Activity[] }) {
  const topics = tracks.flatMap(track => track.modules.flatMap(module => module.topics));
  const counts = topicStatusCounts(topics, progress);
  const percent = completionPercent(topics, progress);
  const next = getUpNext(tracks, progress, 5);
  const dates = activity.map(activityDate).filter(Boolean);
  const hours = hoursLoggedThisWeek(activity.filter(item => item.hours).map(item => ({ date: activityDate(item), hours: item.hours ?? 0 })));
  return <>
    <h1 className="text-3xl font-bold">My progress</h1><p className="muted mt-2">Keep building momentum, one topic at a time.</p>
    {!tracks.length && <section className="panel mt-6"><p className="muted">Your curriculum has not been imported yet. Ask an administrator to import the default curriculum.</p></section>}
    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
      <Metric label="Overall completion" value={`${percent}%`} detail={<div className="h-2 rounded bg-slate-200 mt-2"><div className="h-2 rounded bg-blue-600" style={{ width: `${percent}%` }}/></div>}/>
      <Metric label="Completed topics" value={String(counts.completed)} detail={`${counts.inProgress} in progress · ${counts.pending} pending`}/>
      <Metric label="Current streak" value={String(calculateStreak(dates))} detail={<span className="inline-flex items-center gap-1"><Flame size={14}/> consecutive days</span>}/>
      <Metric label="Hours this week" value={hours.toFixed(1)} detail={<span className="inline-flex items-center gap-1"><Clock3 size={14}/> logged learning time</span>}/>
    </div>
    <div className="grid lg:grid-cols-2 gap-4 mt-6">
      <section className="panel"><h2 className="font-bold text-lg mb-3">Your learning tracks</h2>
        {tracks.map(track => {
          const trackTopics = track.modules.flatMap(module => module.topics);
          const trackPercent = completionPercent(trackTopics, progress);
          return <div key={track.id} className="mb-4 last:mb-0"><div className="flex justify-between gap-3 text-sm"><b>{track.title}</b><span>{trackPercent}%</span></div>
            <div className="h-2 rounded bg-slate-200 mt-2"><div className="h-2 rounded bg-blue-600" style={{ width: `${trackPercent}%` }}/></div>
          </div>;
        })}
      </section>
      <section className="panel"><h2 className="font-bold text-lg mb-3">Up next</h2>
        {next.length ? next.map(item => <div key={item.topic.id} className="py-2 border-b last:border-0"><b className="text-sm">{item.topic.title}</b><p className="muted text-xs">{item.trackTitle} · {item.moduleTitle}</p></div>) : <p className="muted text-sm">You have completed all available topics. Great work!</p>}
      </section>
    </div>
    <section className="panel mt-4"><h2 className="font-bold text-lg mb-3">Recent activity</h2>
      {activity.length ? activity.slice(0, 8).map(item => <div key={item.id} className="flex justify-between gap-3 py-2 border-b last:border-0 text-sm"><span>{item.message}</span><span className="muted whitespace-nowrap">{activityDate(item)}</span></div>) : <p className="muted text-sm">Your learning activity will appear here as you update topics.</p>}
    </section>
    <section className="panel mt-4"><h2 className="font-bold text-lg mb-3">Milestones</h2>
      {tracks.flatMap(track => (track.milestones ?? []).map(milestone => ({ ...milestone, trackTitle: track.title, state: evaluateMilestone(milestone.requiredTopicIds ?? [], progress) }))).map(milestone =>
        <div key={milestone.id} className="flex items-center justify-between gap-3 py-2 border-b last:border-0 text-sm">
          <span><b>{milestone.title}</b><span className="muted block text-xs">{milestone.trackTitle}</span></span>
          <span className={milestone.state === 'ACHIEVED' ? 'text-emerald-700' : milestone.state === 'IN_PROGRESS' ? 'text-amber-700' : 'muted'}>{milestone.state === 'ACHIEVED' ? 'Achieved' : milestone.state === 'IN_PROGRESS' ? 'In progress' : 'Locked'}</span>
        </div>)}
      {!tracks.some(track => (track.milestones ?? []).length) && <p className="muted text-sm">Milestones will appear here when defined for a track.</p>}
    </section>
  </>;
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: ReactNode }) {
  return <div className="panel"><p className="muted text-sm">{label}</p><p className="text-3xl font-bold mt-2">{value}</p>{detail && <div className="muted text-xs mt-1">{detail}</div>}</div>;
}

function Curriculum({ tracks, progressByTrack, saveTopic }: {
  tracks: CurriculumTrack[]; progressByTrack: Record<string, Record<string, ProgressEntry>>;
  saveTopic: (trackId: string, topic: CurriculumTopic, status: Status, notes: string, hours: number) => Promise<void>;
}) {
  const [openTrack, setOpenTrack] = useState('');
  const [openModules, setOpenModules] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [difficultyFilter, setDifficultyFilter] = useState('ALL');
  const [trackFilter, setTrackFilter] = useState('ALL');
  const visibleTracks = tracks.filter(track => trackFilter === 'ALL' || track.id === trackFilter);
  return <>
    <h1 className="text-3xl font-bold mb-5">Curriculum</h1>
    <section className="panel mb-5"><div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <label className="text-sm"><span className="block mb-1">Search topics</span><div className="flex items-center border rounded-lg px-2"><Search size={16}/><input className="p-2 w-full bg-transparent outline-none" placeholder="Search by title" value={search} onChange={event => setSearch(event.target.value)}/></div></label>
      <label className="text-sm"><span className="block mb-1">Status</span><select className="w-full border rounded-lg p-2 bg-transparent" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="ALL">All statuses</option><option value="NOT_STARTED">Pending</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option></select></label>
      <label className="text-sm"><span className="block mb-1">Difficulty</span><select className="w-full border rounded-lg p-2 bg-transparent" value={difficultyFilter} onChange={event => setDifficultyFilter(event.target.value)}><option value="ALL">All levels</option><option>BASIC</option><option>INTERMEDIATE</option><option>ADVANCED</option></select></label>
      <label className="text-sm"><span className="block mb-1">Track</span><select className="w-full border rounded-lg p-2 bg-transparent" value={trackFilter} onChange={event => setTrackFilter(event.target.value)}><option value="ALL">All tracks</option>{tracks.map(track => <option key={track.id} value={track.id}>{track.title}</option>)}</select></label>
    </div></section>
    {visibleTracks.map(track => {
      const opened = openTrack === track.id || Boolean(search || statusFilter !== 'ALL' || difficultyFilter !== 'ALL');
      const modules = track.modules.map(module => ({ ...module, topics: module.topics.filter(topic => {
        const entry = progressByTrack[track.id]?.[topic.id];
        return (!search || topic.title.toLowerCase().includes(search.toLowerCase()))
          && (statusFilter === 'ALL' || (entry?.status ?? 'NOT_STARTED') === statusFilter)
          && (difficultyFilter === 'ALL' || topic.difficulty === difficultyFilter);
      }) })).filter(module => module.topics.length > 0);
      if (!modules.length) return null;
      return <section className="panel mb-4" key={track.id}>
        <button className="w-full text-left flex justify-between items-center font-bold" aria-expanded={opened} onClick={() => setOpenTrack(opened ? '' : track.id)}>{track.title}<span>{opened ? '−' : '+'}</span></button>
        {opened && modules.map(module => <div className="mt-4 border-t pt-3" key={module.id}>
          <button className="w-full flex justify-between text-left font-semibold" aria-expanded={openModules.includes(module.id)} onClick={() => setOpenModules(items => items.includes(module.id) ? items.filter(id => id !== module.id) : [...items, module.id])}>{module.title}<span className="muted text-sm">{module.topics.length} topics {openModules.includes(module.id) ? '−' : '+'}</span></button>
          {(openModules.includes(module.id) || Boolean(search || statusFilter !== 'ALL' || difficultyFilter !== 'ALL')) && module.topics.map(topic =>
            <TopicRow key={topic.id} topic={topic} entry={progressByTrack[track.id]?.[topic.id]} onSave={(status, notes, hours) => saveTopic(track.id, topic, status, notes, hours)}/>)}
        </div>)}
      </section>;
    })}
    {!visibleTracks.length && <p className="muted">No curriculum tracks are available.</p>}
  </>;
}

function TopicRow({ topic, entry, onSave }: {
  topic: CurriculumTopic; entry?: ProgressEntry;
  onSave: (status: Status, notes: string, hours: number) => Promise<void>;
}) {
  const [status, setStatus] = useState<Status>(entry?.status ?? 'NOT_STARTED');
  const [notes, setNotes] = useState(entry?.notes ?? '');
  const [hours, setHours] = useState(String(entry?.hoursSpent ?? 0));
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setStatus(entry?.status ?? 'NOT_STARTED');
    setNotes(entry?.notes ?? '');
    setHours(String(entry?.hoursSpent ?? 0));
  }, [entry]);
  const cycle = status === 'NOT_STARTED' ? 'IN_PROGRESS' : status === 'IN_PROGRESS' ? 'COMPLETED' : 'NOT_STARTED';
  const save = async (nextStatus = status) => {
    setSaving(true);
    try { await onSave(nextStatus, notes, Number(hours) || 0); setStatus(nextStatus); }
    finally { setSaving(false); }
  };
  return <div className="py-3 border-b last:border-0">
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0"><p className="text-sm font-medium">{topic.title}</p><p className="muted text-xs">{topic.difficulty ?? 'BASIC'} · {topic.estimatedHours} estimated hours</p></div>
      <div className="flex items-center gap-2"><button className="text-xs text-blue-600 underline" onClick={() => setExpanded(value => !value)}>{expanded ? 'Hide details' : 'Notes & hours'}</button>
        <button disabled={saving} aria-label={`Change ${topic.title} status; currently ${statusLabel(status)}`} className={`text-xs rounded-lg px-3 py-2 disabled:opacity-50 ${status === 'COMPLETED' ? 'bg-emerald-100 text-emerald-800' : status === 'IN_PROGRESS' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`} onClick={() => void save(cycle)}>{status === 'COMPLETED' ? <CheckCircle2 className="inline" size={13}/> : status === 'IN_PROGRESS' ? <CircleDot className="inline" size={13}/> : <Circle className="inline" size={13}/>} {statusLabel(status)}</button>
      </div>
    </div>
    {expanded && <div className="mt-3 grid sm:grid-cols-[1fr_120px] gap-3">
      <label className="text-xs">Notes<textarea className="block w-full border rounded-lg p-2 mt-1 bg-transparent" rows={2} value={notes} maxLength={4000} onChange={event => setNotes(event.target.value)} placeholder="What did you learn? What needs review?"/></label>
      <label className="text-xs">Hours spent<input className="block w-full border rounded-lg p-2 mt-1 bg-transparent" type="number" min="0" max="100000" step="0.5" value={hours} onChange={event => setHours(event.target.value)}/></label>
      {topic.resourceLinks?.length ? <div className="sm:col-span-2 text-xs"><b>Resources</b>{topic.resourceLinks.map((link, index) => { const url = typeof link === 'string' ? link : link.url; const title = typeof link === 'string' ? link : link.title ?? link.url; return <a key={index} className="block text-blue-600 underline mt-1" href={url} target="_blank" rel="noreferrer">{title}</a>; })}</div> : null}
      <button disabled={saving} className="sm:col-span-2 justify-self-start bg-blue-600 text-white rounded-lg px-3 py-2 text-xs disabled:opacity-50" onClick={() => void save()}>Save notes and hours</button>
    </div>}
  </div>;
}

function Timeline({ tracks, progressByTrack, plans, defaults, activity, savePlan }: {
  tracks: CurriculumTrack[]; progressByTrack: Record<string, Record<string, ProgressEntry>>;
  plans: Record<string, { plannedStartDate?: string; plannedEndDate?: string }>;
  defaults: Record<string, { plannedStartDate?: string; plannedEndDate?: string }>;
  activity: Activity[];
  savePlan: (trackId: string, start: string, end: string) => Promise<void>;
}) {
  return <><h1 className="text-3xl font-bold mb-2">Learning timeline</h1><p className="muted mb-5">Set target dates for each track and follow module progress against your plan.</p>
    {tracks.map(track => <TimelineTrack key={track.id} track={track} progress={progressByTrack[track.id] ?? {}} plan={plans[track.id] ?? defaults[track.id] ?? {}} inherited={!plans[track.id]} activity={activity} onSave={(start, end) => savePlan(track.id, start, end)}/>)}
  </>;
}
function TimelineTrack({ track, progress, plan, inherited, activity, onSave }: {
  track: CurriculumTrack; progress: Record<string, ProgressEntry>;
  plan: { plannedStartDate?: string; plannedEndDate?: string }; inherited: boolean; activity: Activity[];
  onSave: (start: string, end: string) => Promise<void>;
}) {
  const [start, setStart] = useState(plan.plannedStartDate ?? '');
  const [end, setEnd] = useState(plan.plannedEndDate ?? '');
  useEffect(() => { setStart(plan.plannedStartDate ?? ''); setEnd(plan.plannedEndDate ?? ''); }, [plan.plannedStartDate, plan.plannedEndDate]);
  const topics = track.modules.flatMap(module => module.topics);
  const totalHours = topics.reduce((sum, topic) => sum + topic.estimatedHours, 0);
  const completedHours = topics.filter(topic => progress[topic.id]?.status === 'COMPLETED').reduce((sum, topic) => sum + topic.estimatedHours, 0);
  const cutoff = new Date(); cutoff.setUTCDate(cutoff.getUTCDate() - 13);
  const paceHours = activity.filter(item => activityDate(item) >= cutoff.toISOString().slice(0, 10)).map(item => item.hours ?? 0);
  const projection = projectFinishDate(totalHours, completedHours, paceHours, 14);
  const todayPosition = start && end && end > start ? Math.max(0, Math.min(100, (new Date(today()).getTime() - new Date(start).getTime()) / (new Date(end).getTime() - new Date(start).getTime()) * 100)) : null;
  return <section className="panel mb-4"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-bold">{track.title}</h2><span className="muted text-xs">{inherited ? 'Using cohort default dates' : 'Your custom plan'}</span></div>
    <div className="grid sm:grid-cols-3 gap-3 mt-4"><label className="text-xs">Planned start<input className="block border rounded-lg p-2 mt-1 bg-transparent" type="date" value={start} onChange={event => setStart(event.target.value)}/></label>
      <label className="text-xs">Planned end<input className="block border rounded-lg p-2 mt-1 bg-transparent" type="date" value={end} onChange={event => setEnd(event.target.value)}/></label>
      <button className="self-end bg-blue-600 text-white rounded-lg p-2 text-sm" onClick={() => void onSave(start, end)}>Save plan</button></div>
    {projection && <p className="muted text-xs mt-3">Estimated finish at your recent pace: <b>{projection}</b></p>}
    {start && end && <div className="mt-4"><div className="relative h-3 rounded bg-slate-200"><div className="absolute inset-y-0 left-0 rounded bg-blue-200" style={{ width: '100%' }}/>{todayPosition !== null && <div title="Today" aria-label="Today marker" className="absolute -top-2 h-7 border-l-2 border-slate-900" style={{ left: String(todayPosition) + '%' }}/>}</div><div className="flex justify-between text-xs muted mt-1"><span>{start}</span><span>Today</span><span>{end}</span></div></div>}
    <div className="mt-5 space-y-3">{track.modules.map(module => {
      const ids = module.topics.map(topic => topic.id);
      const completed = ids.filter(id => progress[id]?.status === 'COMPLETED').length;
      const state = start && end ? moduleTimelineStatus(ids, progress, start, end, today()) : ids.length && completed === ids.length ? 'COMPLETED' : 'NOT_STARTED';
      const label = state === 'COMPLETED' ? 'Completed' : state === 'OVERDUE' ? 'Overdue' : state === 'ON_TRACK' ? 'On track' : 'Not started';
      return <div key={module.id} className="border-t pt-3"><div className="flex justify-between gap-3 text-sm"><b>{module.title}</b><span className="muted">{label} · {completed}/{ids.length}</span></div>
        <div className="h-2 bg-slate-200 rounded mt-2"><div className={`h-2 rounded ${state === 'COMPLETED' ? 'bg-emerald-600' : state === 'OVERDUE' ? 'bg-rose-500' : 'bg-blue-600'}`} style={{ width: `${ids.length ? completed / ids.length * 100 : 0}%` }}/></div>
      </div>;
    })}</div>
  </section>;
}

function Cohort({ uid, visibility, tracks }: { uid: string; visibility: 'FULL' | 'ANONYMIZED'; tracks: CurriculumTrack[] }) {
  const [rows, setRows] = useState<Array<{ uid: string; name: string; stats: Record<string, unknown> }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const snapshot = await getDocs(query(collection(db, 'userStats'), where('active', '==', true)));
        const profileDocs = visibility === 'FULL'
          ? await getDocs(collection(db, 'publicProfiles'))
          : null;
        const names = new Map(profileDocs?.docs.map(item => [item.id, String(item.data().displayName ?? 'Learner')]) ?? []);
        const data = snapshot.docs.map((item, index) => ({
          uid: item.id, name: item.id === uid ? 'You' : visibility === 'FULL' ? names.get(item.id) ?? 'Learner' : `Learner ${index + 1}`,
          stats: item.data() as Record<string, unknown>
        })).sort((a, b) => Number(b.stats.overallPercent ?? 0) - Number(a.stats.overallPercent ?? 0));
        if (live) setRows(data);
      } catch (loadError) { if (live) setError(messageForError(loadError)); }
      finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [uid, visibility]);
  if (loading) return <p className="muted">Loading cohort progress…</p>;
  return <><h1 className="text-3xl font-bold mb-2">Cohort progress</h1><p className="muted mb-5">{visibility === 'ANONYMIZED' ? 'Learner names are hidden by the cohort privacy setting.' : 'See how the cohort is progressing together.'}</p>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <section className="panel overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left border-b"><th className="py-3">Learner</th><th>Overall</th><th>Completed</th><th>Hours</th><th>Streak</th><th>Last active</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.uid} className="border-b last:border-0"><td className="py-3 font-medium">{row.name}</td><td>{Number(row.stats.overallPercent ?? 0)}%</td><td>{Number(row.stats.topicsCompleted ?? 0)}</td><td>{Number(row.stats.hoursTotal ?? 0).toFixed(1)}</td><td>{Number(row.stats.streak ?? 0)}</td><td>{String(row.stats.lastActiveDate ?? '—')}</td></tr>)}</tbody>
    </table>{!rows.length && <p className="muted py-5">Cohort summaries will appear as learners record progress.</p>}</section>
    {rows.length > 0 && <div className="grid lg:grid-cols-2 gap-4 mt-4">
      <section className="panel"><h2 className="font-bold mb-3">Progress comparison</h2><div className="h-64"><ResponsiveContainer width="100%" height="100%"><BarChart data={rows.map(row => ({ name: row.name, completion: Number(row.stats.overallPercent ?? 0) }))}><CartesianGrid strokeDasharray="3 3"/><XAxis dataKey="name" hide/><YAxis domain={[0, 100]}/><Tooltip/><Bar dataKey="completion" name="Completion %" fill="#2563eb"/></BarChart></ResponsiveContainer></div></section>
      <section className="panel"><h2 className="font-bold mb-3">Cohort average by track</h2><div className="h-64"><ResponsiveContainer width="100%" height="100%"><BarChart data={tracks.map(track => ({ name: track.title, average: Math.round(rows.reduce((sum, row) => sum + Number((row.stats.trackPercents as Record<string, number> | undefined)?.[track.id] ?? 0), 0) / rows.length) }))}><CartesianGrid strokeDasharray="3 3"/><XAxis dataKey="name" hide/><YAxis domain={[0, 100]}/><Tooltip/><Bar dataKey="average" name="Average %" fill="#0d9488"/></BarChart></ResponsiveContainer></div></section>
    </div>}
  </>;
}

function Admin({ uid, tracks, setTracks, settings, setSettings }: {
  uid: string; tracks: CurriculumTrack[]; setTracks: (tracks: CurriculumTrack[] | ((previous: CurriculumTrack[]) => CurriculumTrack[])) => void;
  settings: Settings; setSettings: (settings: Settings) => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [users, setUsers] = useState<Array<{ uid: string; name: string; email: string; active: boolean }>>([]);
  const [invites, setInvites] = useState<Array<{ email: string; name: string; role: string; active: boolean }>>([]);
  const [adminIds, setAdminIds] = useState<string[]>([]);
  const [newTrackTitle, setNewTrackTitle] = useState('');
  const [newTrackSlug, setNewTrackSlug] = useState('');
  const [selectedTrackId, setSelectedTrackId] = useState(tracks[0]?.id ?? '');
  const [selectedModuleId, setSelectedModuleId] = useState('');
  const [newModuleTitle, setNewModuleTitle] = useState('');
  const [newTopicTitle, setNewTopicTitle] = useState('');
  const [newTopicHours, setNewTopicHours] = useState('1');
  const [newTopicDifficulty, setNewTopicDifficulty] = useState('BASIC');
  const [newTopicLinks, setNewTopicLinks] = useState('');
  const [milestoneTitle, setMilestoneTitle] = useState('');
  const [visibility, setVisibility] = useState(settings.visibility ?? 'FULL');
  const [defaultPlans, setDefaultPlans] = useState(settings.defaultPlans ?? {});
  const [selectedProgress, setSelectedProgress] = useState('');
  const refreshUsers = useCallback(async () => {
    const [usersSnapshot, adminsSnapshot, invitesSnapshot] = await Promise.all([
      getDocs(collection(db, 'users')), getDocs(collection(db, 'admins')), getDocs(collection(db, 'invites'))
    ]);
    setUsers(usersSnapshot.docs.map(item => ({ uid: item.id, ...item.data() } as { uid: string; name: string; email: string; active: boolean })));
    setAdminIds(adminsSnapshot.docs.map(item => item.id));
    setInvites(invitesSnapshot.docs.map(item => ({ email: item.id, ...item.data() } as { email: string; name: string; role: string; active: boolean })));
  }, []);
  useEffect(() => { void refreshUsers().catch(error => setMessage(messageForError(error))); }, [refreshUsers]);
  useEffect(() => { if (!selectedTrackId && tracks.length) setSelectedTrackId(tracks[0].id); }, [selectedTrackId, tracks]);
  const persistTrack = async (updated: CurriculumTrack) => {
    await setDoc(doc(db, 'tracks', updated.id), updated);
    setTracks(current => current.map(track => track.id === updated.id ? updated : track).sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0)));
  };
  const updateTrack = async (track: CurriculumTrack, patch: Partial<CurriculumTrack>) => {
    try { await persistTrack({ ...track, ...patch }); setMessage('Track saved.'); }
    catch (error) { setMessage(messageForError(error)); }
  };
  const invite = async () => {
    if (!email.trim() || !name.trim()) { setMessage('Enter both a learner name and email.'); return; }
    try {
      await setDoc(doc(db, 'invites', email.toLowerCase().trim()), {
        name: name.trim(), role: 'USER', active: true, invitedBy: uid, createdAt: serverTimestamp()
      });
      setMessage('Invitation saved. The learner can now register with this email.');
      setEmail(''); setName(''); await refreshUsers();
    } catch (error) { setMessage(messageForError(error)); }
  };
  const toggleInvite = async (inviteItem: typeof invites[number]) => {
    try {
      await setDoc(doc(db, 'invites', inviteItem.email), { active: !inviteItem.active }, { merge: true });
      await refreshUsers(); setMessage(inviteItem.active ? 'Invitation deactivated.' : 'Invitation reactivated.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const seed = async () => {
    try {
      const data = defaultCurriculum as CurriculumTrack[];
      const existingSnapshot = await getDocs(collection(db, 'tracks'));
      const existingSlugs = new Set(existingSnapshot.docs.map(item => String(item.data().slug ?? '')));
      for (const track of data) if (!existingSlugs.has(track.slug)) {
        await setDoc(doc(db, 'tracks', track.id), track);
        existingSlugs.add(track.slug);
      }
      const snapshot = await getDocs(collection(db, 'tracks'));
      setTracks(snapshot.docs.map(item => ({ id: item.id, ...item.data() } as CurriculumTrack)));
      setMessage('Default curriculum imported. Existing tracks were not overwritten.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const toggleUser = async (person: typeof users[number]) => {
    try {
      await setDoc(doc(db, 'users', person.uid), { active: !person.active }, { merge: true });
      const statsSnapshot = await getDoc(doc(db, 'userStats', person.uid));
      if (statsSnapshot.exists()) await updateDoc(doc(db, 'userStats', person.uid), { active: !person.active });
      await refreshUsers();
      setMessage(person.active ? 'Learner deactivated.' : 'Learner reactivated.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const toggleAdmin = async (person: typeof users[number]) => {
    if (person.uid === uid) { setMessage('You cannot remove your own administrator access here.'); return; }
    try {
      if (adminIds.includes(person.uid)) {
        await deleteDoc(doc(db, 'admins', person.uid));
        await setDoc(doc(db, 'users', person.uid), { role: 'USER' }, { merge: true });
      } else {
        await setDoc(doc(db, 'admins', person.uid), { createdAt: serverTimestamp() });
        await setDoc(doc(db, 'users', person.uid), { role: 'ADMIN' }, { merge: true });
      }
      await refreshUsers();
      setMessage(adminIds.includes(person.uid) ? 'Administrator access removed.' : 'Administrator access granted.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const createTrack = async () => {
    const slug = newTrackSlug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    if (!newTrackTitle.trim() || !slug) return;
    if (tracks.some(track => track.slug === slug)) { setMessage('A track with that slug already exists.'); return; }
    try {
      const track: CurriculumTrack = {
        id: slug, slug, title: newTrackTitle.trim(), description: 'Custom cohort learning track',
        icon: 'book', orderIndex: tracks.length + 1, isCore: false, isArchived: false, modules: [], milestones: []
      };
      await setDoc(doc(db, 'tracks', track.id), track);
      setTracks([...tracks, track]); setSelectedTrackId(track.id);
      setNewTrackTitle(''); setNewTrackSlug(''); setMessage('Custom track created.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const addModule = async () => {
    const track = tracks.find(item => item.id === selectedTrackId);
    if (!track || !newModuleTitle.trim()) return;
    const modules = [...track.modules, { id: track.id + '-module-' + Date.now(), title: newModuleTitle.trim(), orderIndex: track.modules.length + 1, estimatedHours: 1, topics: [] }];
    await updateTrack(track, { modules }); setNewModuleTitle(''); setSelectedModuleId(modules[modules.length - 1].id);
  };
  const addTopic = async () => {
    const track = tracks.find(item => item.id === selectedTrackId);
    const moduleIndex = track?.modules.findIndex(item => item.id === selectedModuleId) ?? -1;
    if (!track || moduleIndex < 0 || !newTopicTitle.trim()) return;
    const modules = [...track.modules];
    const module = modules[moduleIndex];
    const topic: CurriculumTopic = {
      id: module.id + '-topic-' + Date.now(), title: newTopicTitle.trim(),
      orderIndex: module.topics.length + 1, estimatedHours: Math.max(0.5, Number(newTopicHours) || 1),
      difficulty: newTopicDifficulty, resourceLinks: newTopicLinks.split(',').map(link => link.trim()).filter(Boolean).map(url => ({ url, title: url })),
      isCustom: true, ...(track.id === 'data-structures-algorithms' ? { problemsSolved: 0 } : {})
    };
    modules[moduleIndex] = { ...module, topics: [...module.topics, topic], estimatedHours: module.estimatedHours + topic.estimatedHours };
    await updateTrack(track, { modules }); setNewTopicTitle(''); setNewTopicLinks('');
  };
  const updateModule = async (track: CurriculumTrack, moduleId: string, patch: Partial<CurriculumModule>) => {
    await updateTrack(track, { modules: track.modules.map(module => module.id === moduleId ? { ...module, ...patch } : module) });
  };
  const removeModule = async (track: CurriculumTrack, moduleId: string) => {
    if (!confirm('Delete this module and all its topics? Existing progress records will remain private but will no longer appear in the curriculum.')) return;
    await updateTrack(track, { modules: track.modules.filter(module => module.id !== moduleId) });
  };
  const updateTopic = async (track: CurriculumTrack, moduleId: string, topicId: string, patch: Partial<CurriculumTopic>) => {
    await updateTrack(track, { modules: track.modules.map(module => module.id !== moduleId ? module : {
      ...module, topics: module.topics.map(topic => topic.id === topicId ? { ...topic, ...patch } : topic)
    }) });
  };
  const removeTopic = async (track: CurriculumTrack, moduleId: string, topicId: string) => {
    await updateTrack(track, { modules: track.modules.map(module => module.id !== moduleId ? module : {
      ...module, topics: module.topics.filter(topic => topic.id !== topicId)
    }) });
  };
  const moveModule = async (track: CurriculumTrack, index: number, direction: number) => {
    const target = index + direction; if (target < 0 || target >= track.modules.length) return;
    const modules = [...track.modules]; [modules[index], modules[target]] = [modules[target], modules[index]];
    await updateTrack(track, { modules: modules.map((module, orderIndex) => ({ ...module, orderIndex: orderIndex + 1 })) });
  };
  const moveTopic = async (track: CurriculumTrack, moduleId: string, index: number, direction: number) => {
    const modules = track.modules.map(module => {
      if (module.id !== moduleId) return module;
      const target = index + direction; if (target < 0 || target >= module.topics.length) return module;
      const topics = [...module.topics]; [topics[index], topics[target]] = [topics[target], topics[index]];
      return { ...module, topics: topics.map((topic, orderIndex) => ({ ...topic, orderIndex: orderIndex + 1 })) };
    });
    await updateTrack(track, { modules });
  };
  const addMilestone = async () => {
    const track = tracks.find(item => item.id === selectedTrackId);
    if (!track || !milestoneTitle.trim()) return;
    const requiredTopicIds = track.modules.flatMap(module => module.topics.map(topic => topic.id));
    const milestone = { id: track.id + '-milestone-' + Date.now(), title: milestoneTitle.trim(), requiredTopicIds };
    await updateTrack(track, { milestones: [...(track.milestones ?? []), milestone] });
    setMilestoneTitle('');
  };
  const exportProgress = async () => {
    try {
      const rows: string[][] = [['learner_name', 'learner_email', 'track_id', 'topic_id', 'status', 'hours_spent']];
      for (const learner of users) {
        const snapshot = await getDocs(collection(db, 'users', learner.uid, 'progress'));
        for (const progressDoc of snapshot.docs) for (const [topicId, value] of Object.entries(progressDoc.data())) {
          const entry = value as ProgressEntry;
          rows.push([learner.name, learner.email, progressDoc.id, topicId, entry.status ?? 'NOT_STARTED', String(entry.hoursSpent ?? 0)]);
        }
      }
      const csv = rows.map(row => row.map(value => '"' + String(value).replace(/"/g, '""') + '"').join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'backend-preparation-progress.csv'; link.click(); URL.revokeObjectURL(url);
      setMessage('Progress CSV exported.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const viewProgress = async (person: typeof users[number]) => {
    try {
      const snapshot = await getDocs(collection(db, 'users', person.uid, 'progress'));
      const summary = snapshot.docs.map(item => item.id + ': ' + Object.values(item.data()).filter(value => (value as ProgressEntry).status === 'COMPLETED').length + ' completed topics').join(' · ');
      setSelectedProgress(person.name + ': ' + (summary || 'No progress recorded yet.'));
    } catch (error) { setMessage(messageForError(error)); }
  };
  const saveSettings = async () => {
    try {
      const next = { visibility, defaultPlans };
      await setDoc(doc(db, 'settings', 'app'), next);
      setSettings(next); setMessage('Cohort settings saved.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const selectedTrack = tracks.find(track => track.id === selectedTrackId);
  return <><h1 className="text-3xl font-bold mb-5">Admin workspace</h1>
    <section className="panel mb-4"><h2 className="font-bold">Invite management</h2><div className="grid sm:grid-cols-[1fr_1fr_auto] gap-2 mt-3">
      <input className="border rounded p-2 bg-transparent" aria-label="Learner name" placeholder="Name" value={name} onChange={event => setName(event.target.value)}/>
      <input className="border rounded p-2 bg-transparent" aria-label="Learner email" type="email" placeholder="Email" value={email} onChange={event => setEmail(event.target.value)}/>
      <button className="bg-blue-600 text-white rounded p-2" onClick={() => void invite()}>Add invite</button>
    </div>
    <div className="mt-3">{invites.map(item => <div key={item.email} className="flex justify-between gap-3 border-t py-2 text-sm"><span>{item.name} · {item.email} <span className="muted">({item.active ? 'Active' : 'Inactive'})</span></span><button className="text-blue-600 underline" onClick={() => void toggleInvite(item)}>{item.active ? 'Deactivate' : 'Reactivate'}</button></div>)}</div></section>
    <section className="panel mb-4"><div className="flex justify-between gap-3"><h2 className="font-bold">Learners and administrators</h2><button className="text-sm text-blue-600 underline" onClick={() => void exportProgress()}>Export all progress CSV</button></div>
      <div className="mt-3">{users.map(person => <div key={person.uid} className="flex flex-wrap justify-between gap-3 border-t py-2 text-sm"><span>{person.name} · {person.email} <span className="muted">({person.active ? 'Active' : 'Inactive'}{adminIds.includes(person.uid) ? ', Admin' : ''})</span></span><div className="flex gap-3"><button className="text-blue-600 underline" onClick={() => void viewProgress(person)}>View progress</button><button className="text-blue-600 underline" onClick={() => void toggleUser(person)}>{person.active ? 'Deactivate' : 'Reactivate'}</button><button className="text-blue-600 underline" onClick={() => void toggleAdmin(person)}>{adminIds.includes(person.uid) ? 'Remove admin' : 'Make admin'}</button></div></div>)}</div>
      {selectedProgress && <p role="status" className="mt-3 text-sm bg-slate-50 dark:bg-slate-800 p-3 rounded">{selectedProgress}</p>}
    </section>
    <section className="panel mb-4"><h2 className="font-bold">Curriculum manager</h2><p className="muted text-sm">{tracks.length} tracks available. Import adds only missing slugs and never overwrites an existing track.</p>
      <button className="bg-blue-600 text-white rounded p-2 mt-3" onClick={() => void seed()}>Import default curriculum</button>
      <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-2 mt-4"><input className="border rounded p-2 bg-transparent" aria-label="New track title" placeholder="Custom track title" value={newTrackTitle} onChange={event => setNewTrackTitle(event.target.value)}/><input className="border rounded p-2 bg-transparent" aria-label="New track slug" placeholder="track-slug" value={newTrackSlug} onChange={event => setNewTrackSlug(event.target.value)}/><button className="border rounded p-2" onClick={() => void createTrack()}>Add track</button></div>
      <div className="mt-4"><label className="text-sm">Select track<select className="block w-full border rounded p-2 mt-1 bg-transparent" value={selectedTrackId} onChange={event => { setSelectedTrackId(event.target.value); setSelectedModuleId(''); }}><option value="">Choose a track</option>{tracks.map(track => <option key={track.id} value={track.id}>{track.title}{track.isArchived ? ' (Archived)' : ''}</option>)}</select></label></div>
      {selectedTrack && <div className="mt-4 border-t pt-4">
        <div className="flex flex-wrap gap-2"><input className="border rounded p-2 bg-transparent flex-1" aria-label="Edit track title" value={selectedTrack.title} onChange={event => setTracks(tracks.map(track => track.id === selectedTrack.id ? { ...track, title: event.target.value } : track))} onBlur={event => void updateTrack(selectedTrack, { title: event.target.value })}/><button className="border rounded p-2 text-sm" onClick={() => void updateTrack(selectedTrack, { isArchived: !selectedTrack.isArchived })}>{selectedTrack.isArchived ? 'Unarchive' : 'Archive'}</button><button className="border rounded p-2 text-sm text-red-600" onClick={() => { if (confirm('Permanently delete this track?')) void deleteDoc(doc(db, 'tracks', selectedTrack.id)).then(() => setTracks(tracks.filter(track => track.id !== selectedTrack.id))); }}>Delete track</button></div>
        <div className="grid sm:grid-cols-[1fr_auto] gap-2 mt-4"><input className="border rounded p-2 bg-transparent" placeholder="New module title" aria-label="New module title" value={newModuleTitle} onChange={event => setNewModuleTitle(event.target.value)}/><button className="bg-blue-600 text-white rounded p-2" onClick={() => void addModule()}>Add module</button></div>
        {selectedTrack.modules.map((module, moduleIndex) => <div key={module.id} className="mt-4 border rounded-lg p-3">
          <div className="flex flex-wrap gap-2 items-center"><input className="border rounded p-2 bg-transparent flex-1" aria-label="Module title" defaultValue={module.title} onBlur={event => { if (event.target.value !== module.title) void updateModule(selectedTrack, module.id, { title: event.target.value }); }}/><button className="text-xs border rounded px-2 py-1" onClick={() => void moveModule(selectedTrack, moduleIndex, -1)}>↑</button><button className="text-xs border rounded px-2 py-1" onClick={() => void moveModule(selectedTrack, moduleIndex, 1)}>↓</button><button className="text-xs text-red-600" onClick={() => void removeModule(selectedTrack, module.id)}>Delete module</button></div>
          <div className="mt-3 space-y-2">{module.topics.map((topic, topicIndex) => <div key={topic.id} className="grid sm:grid-cols-[1fr_130px_90px_auto_auto] gap-2 items-center"><input className="border rounded p-2 bg-transparent text-sm" aria-label="Topic title" defaultValue={topic.title} onBlur={event => { if (event.target.value !== topic.title) void updateTopic(selectedTrack, module.id, topic.id, { title: event.target.value }); }}/><select className="border rounded p-2 bg-transparent text-xs" aria-label="Topic difficulty" value={topic.difficulty ?? 'BASIC'} onChange={event => void updateTopic(selectedTrack, module.id, topic.id, { difficulty: event.target.value })}><option>BASIC</option><option>INTERMEDIATE</option><option>ADVANCED</option></select><input className="border rounded p-2 bg-transparent text-xs" aria-label="Estimated hours" type="number" min="0" step="0.5" defaultValue={topic.estimatedHours} onBlur={event => void updateTopic(selectedTrack, module.id, topic.id, { estimatedHours: Number(event.target.value) || 0 })}/><button className="text-xs border rounded px-2 py-1" onClick={() => void moveTopic(selectedTrack, module.id, topicIndex, -1)}>↑</button><button className="text-xs text-red-600" onClick={() => void removeTopic(selectedTrack, module.id, topic.id)}>Delete</button></div>)}</div>
          <button className="text-xs text-blue-600 underline mt-3" onClick={() => { setSelectedTrackId(selectedTrack.id); setSelectedModuleId(module.id); }}>Use this module for new topics</button>
        </div>)}
        <div className="mt-4 border-t pt-4"><h3 className="font-semibold text-sm">Add a topic</h3><div className="grid sm:grid-cols-2 gap-2 mt-2"><select className="border rounded p-2 bg-transparent" aria-label="Topic module" value={selectedModuleId} onChange={event => setSelectedModuleId(event.target.value)}><option value="">Choose module</option>{selectedTrack.modules.map(module => <option key={module.id} value={module.id}>{module.title}</option>)}</select><input className="border rounded p-2 bg-transparent" placeholder="Topic title" aria-label="New topic title" value={newTopicTitle} onChange={event => setNewTopicTitle(event.target.value)}/><input className="border rounded p-2 bg-transparent" type="number" min="0.5" step="0.5" aria-label="Topic estimated hours" value={newTopicHours} onChange={event => setNewTopicHours(event.target.value)}/><select className="border rounded p-2 bg-transparent" value={newTopicDifficulty} onChange={event => setNewTopicDifficulty(event.target.value)}><option>BASIC</option><option>INTERMEDIATE</option><option>ADVANCED</option></select><input className="border rounded p-2 bg-transparent sm:col-span-2" placeholder="Resource URLs, comma separated (optional)" aria-label="Resource URLs" value={newTopicLinks} onChange={event => setNewTopicLinks(event.target.value)}/></div><button className="bg-blue-600 text-white rounded p-2 mt-2" onClick={() => void addTopic()}>Add topic</button></div>
        <div className="mt-4 border-t pt-4"><h3 className="font-semibold text-sm">Milestones</h3><div className="flex gap-2 mt-2"><input className="border rounded p-2 bg-transparent flex-1" placeholder="Milestone title (requires all track topics)" aria-label="Milestone title" value={milestoneTitle} onChange={event => setMilestoneTitle(event.target.value)}/><button className="border rounded p-2" onClick={() => void addMilestone()}>Add milestone</button></div>{(selectedTrack.milestones ?? []).map(milestone => <div key={milestone.id} className="flex justify-between py-2 text-sm border-t mt-2"><span>{milestone.title}</span><button className="text-red-600 underline" onClick={() => void updateTrack(selectedTrack, { milestones: (selectedTrack.milestones ?? []).filter(item => item.id !== milestone.id) })}>Delete</button></div>)}</div>
      </div>}
    </section>
    <section className="panel"><h2 className="font-bold">Cohort settings</h2><label className="block text-sm mt-3">Profile visibility<select className="block border rounded p-2 mt-1 bg-transparent" value={visibility} onChange={event => setVisibility(event.target.value as 'FULL' | 'ANONYMIZED')}><option value="FULL">Full names</option><option value="ANONYMIZED">Anonymized learners</option></select></label>
      <div className="mt-4"><h3 className="font-semibold text-sm">Default cohort plan dates</h3>{tracks.filter(track => !track.isArchived).map(track => <div key={track.id} className="grid sm:grid-cols-[1fr_1fr_1fr] gap-2 mt-2 items-center"><span className="text-sm">{track.title}</span><input className="border rounded p-2 bg-transparent text-xs" type="date" aria-label={track.title + ' default start date'} value={defaultPlans[track.id]?.plannedStartDate ?? ''} onChange={event => setDefaultPlans(value => ({ ...value, [track.id]: { ...value[track.id], plannedStartDate: event.target.value } }))}/><input className="border rounded p-2 bg-transparent text-xs" type="date" aria-label={track.title + ' default end date'} value={defaultPlans[track.id]?.plannedEndDate ?? ''} onChange={event => setDefaultPlans(value => ({ ...value, [track.id]: { ...value[track.id], plannedEndDate: event.target.value } }))}/></div>)}</div>
      <button className="bg-blue-600 text-white rounded p-2 mt-3" onClick={() => void saveSettings()}>Save settings</button>
    </section>
    {message && <p role="status" className="mt-3 text-sm">{message}</p>}
  </>;
}
