import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { readFileSync } from 'node:fs';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-preparation-tracker',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') }
  });
});
afterAll(async () => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', 'learner'), {
      name: 'Learner', email: 'learner@example.com', role: 'USER', active: true
    });
    await setDoc(doc(db, 'users', 'inactive'), {
      name: 'Inactive', email: 'inactive@example.com', role: 'USER', active: false
    });
    await setDoc(doc(db, 'admins', 'admin'), { createdAt: 'now' });
    await setDoc(doc(db, 'tracks', 'java'), { title: 'Java' });
    await setDoc(doc(db, 'settings', 'app'), { visibility: 'ANONYMIZED', defaultPlans: {} });
    await setDoc(doc(db, 'users', 'learner', 'progress', 'java'), {
      topic: { status: 'COMPLETED', notes: 'private' }
    });
    await setDoc(doc(db, 'publicProfiles', 'learner'), { displayName: 'Learner', initials: 'L' });
  });
});

describe('Firestore authorization', () => {
  const learnerDb = () => env.authenticatedContext('learner', {
    email: 'learner@example.com', email_verified: true
  }).firestore();

  it('denies unauthenticated curriculum reads', async () => {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'tracks', 'java')));
  });
  it('denies an uninvited user profile creation', async () => {
    const db = env.authenticatedContext('stranger', {
      email: 'stranger@example.com', email_verified: true
    }).firestore();
    await assertFails(setDoc(doc(db, 'users', 'stranger'), {
      name: 'Stranger', email: 'stranger@example.com', role: 'USER',
      active: true, targetRole: 'BACKEND', createdAt: new Date()
    }));
  });
  it('prevents learners reading another learner progress', async () => {
    await assertFails(getDoc(doc(learnerDb(), 'users', 'other', 'progress', 'java')));
  });
  it('allows learners to update their own progress', async () => {
    await assertSucceeds(setDoc(doc(learnerDb(), 'users', 'learner', 'progress', 'java'), {
      topic: { status: 'IN_PROGRESS', notes: 'Working through this' }
    }));
  });
  it('prevents learners editing curriculum and settings', async () => {
    const db = learnerDb();
    await assertFails(setDoc(doc(db, 'tracks', 'new'), { title: 'No' }));
    await assertFails(updateDoc(doc(db, 'settings', 'app'), { visibility: 'FULL' }));
  });
  it('prevents learners changing their role', async () => {
    await assertFails(updateDoc(doc(learnerDb(), 'users', 'learner'), { role: 'ADMIN' }));
  });
  it('denies deactivated accounts', async () => {
    const db = env.authenticatedContext('inactive', {
      email: 'inactive@example.com', email_verified: true
    }).firestore();
    await assertFails(getDoc(doc(db, 'tracks', 'java')));
  });
  it('allows admins to manage curriculum and invites', async () => {
    const db = env.authenticatedContext('admin').firestore();
    await assertSucceeds(setDoc(doc(db, 'tracks', 'new'), { title: 'Custom' }));
    await assertSucceeds(setDoc(doc(db, 'invites', 'new@example.com'), {
      name: 'New learner', role: 'USER', active: true, createdAt: new Date()
    }));
  });
  it('hides other public profiles in anonymized mode', async () => {
    await assertFails(getDoc(doc(learnerDb(), 'publicProfiles', 'other')));
  });
  it('allows an owner to read their own public profile in anonymized mode', async () => {
    await assertSucceeds(getDoc(doc(learnerDb(), 'publicProfiles', 'learner')));
  });
  it('rejects invalid aggregate percentages', async () => {
    await assertFails(setDoc(doc(learnerDb(), 'userStats', 'learner'), {
      overallPercent: 120, trackPercents: {}, topicsCompleted: 0, topicsInProgress: 0,
      topicsPending: 0, hoursTotal: 0, streak: 0, lastActiveDate: null, achievedMilestones: [], active: true, active: true
    }));
  });
  it('allows well-formed aggregate summaries for their owner', async () => {
    await assertSucceeds(setDoc(doc(learnerDb(), 'userStats', 'learner'), {
      overallPercent: 50, trackPercents: { java: 50 }, topicsCompleted: 2,
      topicsInProgress: 1, topicsPending: 1, hoursTotal: 3.5, streak: 2,
      lastActiveDate: '2026-01-01', achievedMilestones: [], active: true
    }));
  });
  it('denies a learner writing another learner aggregate', async () => {
    await assertFails(setDoc(doc(learnerDb(), 'userStats', 'other'), {
      overallPercent: 0, trackPercents: {}, topicsCompleted: 0, topicsInProgress: 0,
      topicsPending: 0, hoursTotal: 0, streak: 0, lastActiveDate: null, achievedMilestones: []
    }));
  });
});
