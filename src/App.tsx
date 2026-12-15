import { useCallback, useEffect, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import {
  onAuthStateChanged, signInWithPopup, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, createUserWithEmailAndPassword, sendEmailVerification
} from 'firebase/auth';
import {
  collection, doc, getDoc, getDocs, serverTimestamp, setDoc, writeBatch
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
  Search, Flame, Clock3, CheckCircle2, Circle, CircleDot, Moon, Sun
} from 'lucide-react';

type Profile = { name: string; email: string; role: 'ADMIN' | 'USER'; active: boolean; targetRole?: string };
type CurriculumTopic = Topic & { resourceLinks?: Array<string | { title?: string; url: string }>; problemsSolved?: number };
type CurriculumModule = { id: string; title: string; estimatedHours: number; orderIndex?: number; topics: CurriculumTopic[] };
type CurriculumTrack = Track & { slug: string; description?: string; icon?: string; isCore: boolean; isArchived: boolean; milestones?: Array<{ id: string; title: string; requiredTopicIds?: string[] }> };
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
      getDocs(collection(db, 'users', uid, 'activity'))
    ]);
    const loadedTracks = trackSnapshot.docs
      .map(item => ({ id: item.id, ...item.data() } as CurriculumTrack))
      .filter(track => !track.isArchived)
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
    ['/timeline', 'Timeline', CalendarDays], ['/cohort', 'Cohort', Users]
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
        <Route path="/" element={<Dashboard tracks={tracks} progress={mergedProgress} activity={activity}/>}/>
        <Route path="/curriculum" element={<Curriculum tracks={tracks} progressByTrack={progressByTrack} saveTopic={saveTopic}/>}/>
        <Route path="/timeline" element={<Timeline tracks={tracks} progressByTrack={progressByTrack} plans={plans} defaults={settings.defaultPlans ?? {}} activity={activity} savePlan={savePlan}/>}/>
        <Route path="/cohort" element={<Cohort uid={user.uid} visibility={settings.visibility ?? 'FULL'} tracks={tracks}/>}/>
        <Route path="/admin" element={profile.role === 'ADMIN' ? <Admin tracks={tracks} setTracks={setTracks} settings={settings} setSettings={setSettings}/> : <p>Admin access required.</p>}/>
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

function Metric({ label, value, detail }: { label: string; value: string; detail?: React.ReactNode }) {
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
        const snapshot = await getDocs(collection(db, 'userStats'));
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

function Admin({ tracks, setTracks, settings, setSettings }: {
  tracks: CurriculumTrack[]; setTracks: (tracks: CurriculumTrack[]) => void;
  settings: Settings; setSettings: (settings: Settings) => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [users, setUsers] = useState<Array<{ uid: string; name: string; email: string; active: boolean }>>([]);
  const [newTrackTitle, setNewTrackTitle] = useState('');
  const [newTrackSlug, setNewTrackSlug] = useState('');
  const [visibility, setVisibility] = useState(settings.visibility ?? 'FULL');
  const refreshUsers = useCallback(async () => {
    const snapshot = await getDocs(collection(db, 'users'));
    setUsers(snapshot.docs.map(item => ({ uid: item.id, ...item.data() } as { uid: string; name: string; email: string; active: boolean })));
  }, []);
  useEffect(() => { void refreshUsers().catch(error => setMessage(messageForError(error))); }, [refreshUsers]);
  const invite = async () => {
    try {
      await setDoc(doc(db, 'invites', email.toLowerCase().trim()), {
        name: name.trim(), role: 'USER', active: true, createdAt: serverTimestamp()
      });
      setMessage('Invitation saved. The learner can now register with this email.');
      setEmail(''); setName('');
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
      setTracks(snapshot.docs.map(item => ({ id: item.id, ...item.data() } as CurriculumTrack)).filter(track => !track.isArchived));
      setMessage('Default curriculum imported. Existing tracks were not overwritten.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const toggleUser = async (uid: string, active: boolean) => {
    try {
      await setDoc(doc(db, 'users', uid), { active }, { merge: true });
      await refreshUsers();
      setMessage(active ? 'Learner reactivated.' : 'Learner deactivated.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const createTrack = async () => {
    const slug = newTrackSlug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    if (!newTrackTitle.trim() || !slug) return;
    try {
      const id = slug;
      const track: CurriculumTrack = {
        id, slug, title: newTrackTitle.trim(), description: 'Custom cohort learning track',
        icon: 'book', orderIndex: tracks.length + 1, isCore: false, isArchived: false, modules: [], milestones: []
      };
      await setDoc(doc(db, 'tracks', id), track);
      setTracks([...tracks, track]);
      setNewTrackTitle(''); setNewTrackSlug('');
      setMessage('Custom track created. You can add modules and topics by editing its curriculum document.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const exportProgress = async () => {
    try {
      const rows: string[][] = [['learner_name', 'learner_email', 'track_id', 'topic_id', 'status', 'hours_spent']];
      for (const learner of users) {
        const snapshot = await getDocs(collection(db, 'users', learner.uid, 'progress'));
        for (const progressDoc of snapshot.docs) {
          for (const [topicId, value] of Object.entries(progressDoc.data())) {
            const entry = value as ProgressEntry;
            rows.push([learner.name, learner.email, progressDoc.id, topicId, entry.status ?? 'NOT_STARTED', String(entry.hoursSpent ?? 0)]);
          }
        }
      }
      const csv = rows.map(row => row.map(value => '"' + String(value).replace(/"/g, '""') + '"').join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url; link.download = 'backend-preparation-progress.csv'; link.click();
      URL.revokeObjectURL(url);
      setMessage('Progress CSV exported.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  const saveVisibility = async () => {
    try {
      const next = { ...settings, visibility, defaultPlans: settings.defaultPlans ?? {} };
      await setDoc(doc(db, 'settings', 'app'), next);
      setSettings(next);
      setMessage('Cohort visibility setting saved.');
    } catch (error) { setMessage(messageForError(error)); }
  };
  return <><h1 className="text-3xl font-bold mb-5">Admin workspace</h1>
    <section className="panel mb-4"><h2 className="font-bold">Invite a learner</h2><div className="grid sm:grid-cols-[1fr_1fr_auto] gap-2 mt-3">
      <input className="border rounded p-2 bg-transparent" aria-label="Learner name" placeholder="Name" value={name} onChange={event => setName(event.target.value)}/>
      <input className="border rounded p-2 bg-transparent" aria-label="Learner email" type="email" placeholder="Email" value={email} onChange={event => setEmail(event.target.value)}/>
      <button className="bg-blue-600 text-white rounded p-2" onClick={() => void invite()}>Add invite</button>
    </div></section>
    <section className="panel mb-4"><div className="flex justify-between gap-3"><h2 className="font-bold">Learners</h2><button className="text-sm text-blue-600 underline" onClick={() => void exportProgress()}>Export all progress CSV</button></div><div className="mt-3">{users.map(item => <div key={item.uid} className="flex justify-between gap-3 border-t py-2 text-sm"><span>{item.name} · {item.email} <span className="muted">({item.active ? 'Active' : 'Inactive'})</span></span><button className="text-blue-600 underline" onClick={() => void toggleUser(item.uid, !item.active)}>{item.active ? 'Deactivate' : 'Reactivate'}</button></div>)}</div></section>
    <section className="panel mb-4"><h2 className="font-bold">Curriculum manager</h2><p className="muted text-sm">{tracks.length} tracks available.</p><button className="bg-blue-600 text-white rounded p-2 mt-3" onClick={() => void seed()}>Import default curriculum</button>
      <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-2 mt-4"><input className="border rounded p-2 bg-transparent" aria-label="New track title" placeholder="Custom track title" value={newTrackTitle} onChange={event => setNewTrackTitle(event.target.value)}/><input className="border rounded p-2 bg-transparent" aria-label="New track slug" placeholder="track-slug" value={newTrackSlug} onChange={event => setNewTrackSlug(event.target.value)}/><button className="border rounded p-2" onClick={() => void createTrack()}>Add track</button></div>
      <p className="muted text-xs mt-2">Track creation is available here. Module/topic editing and reorder/archive controls are still being completed.</p>
    </section>
    <section className="panel"><h2 className="font-bold">Cohort settings</h2><label className="block text-sm mt-3">Profile visibility<select className="block border rounded p-2 mt-1 bg-transparent" value={visibility} onChange={event => setVisibility(event.target.value as 'FULL' | 'ANONYMIZED')}><option value="FULL">Full names</option><option value="ANONYMIZED">Anonymized learners</option></select></label><button className="bg-blue-600 text-white rounded p-2 mt-3" onClick={() => void saveVisibility()}>Save settings</button></section>
    {message && <p role="status" className="mt-3 text-sm">{message}</p>}
  </>;
}
