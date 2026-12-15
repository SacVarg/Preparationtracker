import { describe, it, expect } from 'vitest';
import {
  completionPercent, evaluateMilestone, calculateStreak, moduleTimelineStatus,
  projectFinishDate, buildUserStats, topicStatusCounts, getUpNext, hoursLoggedThisWeek
} from './progress';

const topics = [
  { id: 'a', title: 'A', estimatedHours: 2, orderIndex: 1 },
  { id: 'b', title: 'B', estimatedHours: 1, orderIndex: 2 }
];
const track = { id: 'x', title: 'X', modules: [{ id: 'm', title: 'M', estimatedHours: 3, topics }] };

describe('progress calculations', () => {
  it('weights completion by estimated hours', () => expect(completionPercent(topics, { a: { status: 'COMPLETED' } })).toBe(67));
  it('returns zero when no positive estimated hours exist', () => expect(completionPercent([{ ...topics[0], estimatedHours: 0 }], {})).toBe(0));
  it('evaluates milestones', () => expect(evaluateMilestone(['a', 'b'], { a: { status: 'COMPLETED' } })).toBe('IN_PROGRESS'));
  it('does not unlock an empty milestone', () => expect(evaluateMilestone([], {})).toBe('LOCKED'));
  it('counts consecutive activity days including today', () => expect(calculateStreak(['2026-01-01', '2026-01-02', '2026-01-03'], '2026-01-03')).toBe(3));
  it('continues yesterday streak when today has no activity', () => expect(calculateStreak(['2026-01-01', '2026-01-02'], '2026-01-03')).toBe(2));
  it('labels overdue modules', () => expect(moduleTimelineStatus(['a'], {}, '2026-01-01', '2026-01-02', '2026-01-03')).toBe('OVERDUE'));
  it('marks work started before planned start as on track', () => expect(moduleTimelineStatus(['a'], { a: { status: 'IN_PROGRESS' } }, '2026-01-10', '2026-01-20', '2026-01-05')).toBe('ON_TRACK'));
  it('marks fully completed modules', () => expect(moduleTimelineStatus(['a'], { a: { status: 'COMPLETED' } }, '2026-01-01', '2026-01-20', '2026-01-05')).toBe('COMPLETED'));
  it('projects finish date from pace', () => expect(projectFinishDate(10, 5, [1, 1], 2, new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-06'));
  it('returns no projection when pace is zero', () => expect(projectFinishDate(10, 5, [0, 0])).toBeNull());
  it('counts topic statuses', () => expect(topicStatusCounts(topics, { a: { status: 'COMPLETED' }, b: { status: 'IN_PROGRESS' } })).toEqual({ completed: 1, inProgress: 1, pending: 0, total: 2 }));
  it('recommends next topics in curriculum order', () => expect(getUpNext([track], { a: { status: 'COMPLETED' } }, 1)[0].topic.id).toBe('b'));
  it('calculates hours in the current Monday-to-Sunday week', () => expect(hoursLoggedThisWeek([{ date: '2026-01-05', hours: 2 }, { date: '2026-01-04', hours: 8 }], '2026-01-07')).toBe(2));
  it('builds cohort-safe summary stats', () => {
    const stats = buildUserStats([track], { x: { a: { status: 'COMPLETED', hoursSpent: 1 }, b: { status: 'IN_PROGRESS', hoursSpent: 0.5 } } }, ['2026-01-03'], '2026-01-03');
    expect(stats.topicsCompleted).toBe(1);
    expect(stats.topicsInProgress).toBe(1);
    expect(stats.overallPercent).toBe(67);
    expect(stats.hoursTotal).toBe(1.5);
  });
});
