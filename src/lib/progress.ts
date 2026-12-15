export type Status = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';
export type Topic = {
  id: string;
  title: string;
  estimatedHours: number;
  difficulty?: 'BASIC' | 'INTERMEDIATE' | 'ADVANCED' | string;
  orderIndex?: number;
};
export type ProgressEntry = {
  status: Status;
  hoursSpent?: number;
  notes?: string;
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string | null;
};
export type Module = {
  id: string;
  title: string;
  estimatedHours: number;
  topics: Topic[];
  orderIndex?: number;
};
export type Track = {
  id: string;
  title: string;
  modules: Module[];
  orderIndex?: number;
};
export type TopicCounts = { completed: number; inProgress: number; pending: number; total: number };
export type ActivityHours = { date: string; hours: number };

const validHours = (hours: number) => Number.isFinite(hours) && hours > 0 ? hours : 0;
const ordered = <T extends { orderIndex?: number; title: string }>(items: T[]) =>
  [...items].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0) || a.title.localeCompare(b.title));

export function completionPercent(topics: Topic[], progress: Record<string, ProgressEntry>): number {
  const total = topics.reduce((sum, topic) => sum + validHours(topic.estimatedHours), 0);
  if (total === 0) return 0;
  const completed = topics.reduce((sum, topic) =>
    sum + (progress[topic.id]?.status === 'COMPLETED' ? validHours(topic.estimatedHours) : 0), 0);
  return Math.round((100 * completed) / total);
}

export function trackPercent(track: Track, progress: Record<string, ProgressEntry>): number {
  return completionPercent(track.modules.flatMap(module => module.topics), progress);
}

export function topicStatusCounts(topics: Topic[], progress: Record<string, ProgressEntry>): TopicCounts {
  return topics.reduce<TopicCounts>((counts, topic) => {
    counts.total += 1;
    const status = progress[topic.id]?.status;
    if (status === 'COMPLETED') counts.completed += 1;
    else if (status === 'IN_PROGRESS') counts.inProgress += 1;
    else counts.pending += 1;
    return counts;
  }, { completed: 0, inProgress: 0, pending: 0, total: 0 });
}

export function getUpNext(tracks: Track[], progress: Record<string, ProgressEntry>, limit = 3): Array<{ trackId: string; trackTitle: string; moduleTitle: string; topic: Topic }> {
  const next: Array<{ trackId: string; trackTitle: string; moduleTitle: string; topic: Topic }> = [];
  if (limit <= 0) return next;
  for (const track of ordered(tracks)) {
    for (const module of ordered(track.modules)) {
      for (const topic of ordered(module.topics)) {
        if (!progress[topic.id] || progress[topic.id].status === 'NOT_STARTED') {
          next.push({ trackId: track.id, trackTitle: track.title, moduleTitle: module.title, topic });
          if (next.length >= Math.max(0, limit)) return next;
        }
      }
    }
  }
  return next;
}

export function evaluateMilestone(requiredTopicIds: string[], progress: Record<string, ProgressEntry>): 'LOCKED' | 'IN_PROGRESS' | 'ACHIEVED' {
  if (requiredTopicIds.length === 0) return 'LOCKED';
  const done = requiredTopicIds.filter(id => progress[id]?.status === 'COMPLETED').length;
  return done === requiredTopicIds.length ? 'ACHIEVED' : done > 0 ? 'IN_PROGRESS' : 'LOCKED';
}

export function calculateStreak(activityDates: string[], today = new Date().toISOString().slice(0, 10)): number {
  const days = new Set(activityDates.filter(date => /^\\d{4}-\\d{2}-\\d{2}$/.test(date)));
  let count = 0;
  const cursor = new Date(`${today}T00:00:00.000Z`);
  if (!days.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  while (days.has(cursor.toISOString().slice(0, 10))) {
    count += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return count;
}

export function hoursLoggedThisWeek(entries: ActivityHours[], today = new Date().toISOString().slice(0, 10)): number {
  const end = new Date(`${today}T00:00:00.000Z`);
  const weekday = (end.getUTCDay() + 6) % 7;
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - weekday);
  const startDate = start.toISOString().slice(0, 10);
  return Math.round(entries.filter(entry => entry.date >= startDate && entry.date <= today)
    .reduce((sum, entry) => sum + validHours(entry.hours), 0) * 10) / 10;
}

export function moduleTimelineStatus(
  topicIds: string[], progress: Record<string, ProgressEntry>, start: string, end: string, today: string
): 'NOT_STARTED' | 'ON_TRACK' | 'OVERDUE' | 'COMPLETED' {
  if (topicIds.length > 0 && topicIds.every(id => progress[id]?.status === 'COMPLETED')) return 'COMPLETED';
  const started = topicIds.some(id => progress[id]?.status === 'IN_PROGRESS' || progress[id]?.status === 'COMPLETED');
  if (today > end) return 'OVERDUE';
  if (today >= start || started) return 'ON_TRACK';
  return 'NOT_STARTED';
}

export function projectFinishDate(
  totalHours: number, completedHours: number, activityHours: number[], windowDays = 14, from = new Date()
): string | null {
  if (!Number.isFinite(windowDays) || windowDays <= 0 || totalHours <= completedHours) return null;
  const pace = activityHours.reduce((sum, hours) => sum + validHours(hours), 0) / windowDays;
  if (pace <= 0) return null;
  const date = new Date(from);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + Math.ceil((totalHours - completedHours) / pace));
  return date.toISOString().slice(0, 10);
}

export function buildUserStats(
  tracks: Track[],
  progressByTrack: Record<string, Record<string, ProgressEntry>>,
  activityDates: string[],
  today = new Date().toISOString().slice(0, 10)
) {
  const allTopics = tracks.flatMap(track => track.modules.flatMap(module => module.topics));
  const allProgress = Object.assign({}, ...Object.values(progressByTrack)) as Record<string, ProgressEntry>;
  const counts = topicStatusCounts(allTopics, allProgress);
  const trackPercents = Object.fromEntries(tracks.map(track => [
    track.id, trackPercent(track, progressByTrack[track.id] ?? {})
  ]));
  const hoursTotal = Object.values(allProgress).reduce((sum, entry) => sum + validHours(entry.hoursSpent ?? 0), 0);
  return {
    overallPercent: completionPercent(allTopics, allProgress),
    trackPercents,
    topicsCompleted: counts.completed,
    topicsInProgress: counts.inProgress,
    topicsPending: counts.pending,
    hoursTotal: Math.round(hoursTotal * 10) / 10,
    streak: calculateStreak(activityDates, today),
    lastActiveDate: [...activityDates].sort().at(-1) ?? null,
    active: true
  };
}
