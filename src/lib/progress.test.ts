import {describe,it,expect} from 'vitest';
import {completionPercent,evaluateMilestone,calculateStreak,moduleTimelineStatus,projectFinishDate,buildUserStats} from './progress';
const topics=[{id:'a',title:'A',estimatedHours:2},{id:'b',title:'B',estimatedHours:1}];
describe('progress calculations',()=>{
it('weights completion by estimated hours',()=>expect(completionPercent(topics,{a:{status:'COMPLETED'}})).toBe(67));
it('evaluates milestones',()=>expect(evaluateMilestone(['a','b'],{a:{status:'COMPLETED'}})).toBe('IN_PROGRESS'));
it('counts consecutive activity days',()=>expect(calculateStreak(['2026-01-01','2026-01-02','2026-01-03'],'2026-01-03')).toBe(3));
it('labels overdue modules',()=>expect(moduleTimelineStatus(['a'],{},'2026-01-01','2026-01-02','2026-01-03')).toBe('OVERDUE'));
it('projects finish date from pace',()=>expect(projectFinishDate(10,5,[1,1],2,new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-06'));
it('builds a compact stats summary',()=>expect(buildUserStats([{id:'x',title:'X',modules:[{id:'m',title:'M',estimatedHours:2,topics}]}],{x:{a:{status:'COMPLETED'}}},[]).topicsCompleted).toBe(1));
});
