import {beforeAll,afterAll,beforeEach,describe,it} from 'vitest';
import {initializeTestEnvironment,assertFails,assertSucceeds} from '@firebase/rules-unit-testing';
import type {RulesTestEnvironment} from '@firebase/rules-unit-testing';
import {doc,getDoc,setDoc,updateDoc} from 'firebase/firestore';
import {readFileSync} from 'node:fs';
let env:RulesTestEnvironment;
beforeAll(async()=>{env=await initializeTestEnvironment({projectId:'demo-preparation-tracker',firestore:{rules:readFileSync('firestore.rules','utf8')}})});
afterAll(async()=>env.cleanup());
beforeEach(async()=>{await env.clearFirestore();await env.withSecurityRulesDisabled(async c=>{const db=c.firestore();await setDoc(doc(db,'users','learner'),{name:'Learner',email:'learner@example.com',role:'USER',active:true});await setDoc(doc(db,'users','inactive'),{name:'Inactive',email:'inactive@example.com',role:'USER',active:false});await setDoc(doc(db,'admins','admin'),{createdAt:'now'});await setDoc(doc(db,'tracks','java'),{title:'Java'});await setDoc(doc(db,'settings','app'),{visibility:'ANONYMIZED'});await setDoc(doc(db,'users','learner','progress','java'),{topic:{status:'COMPLETED',notes:'private'}});await setDoc(doc(db,'publicProfiles','learner'),{displayName:'Learner',initials:'L'});})});
describe('Firestore authorization',()=>{
it('denies unauthenticated curriculum reads',async()=>{await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(),'tracks','java')))});
it('denies an uninvited user profile creation',async()=>{const db=env.authenticatedContext('stranger',{email:'stranger@example.com',email_verified:true}).firestore();await assertFails(setDoc(doc(db,'users','stranger'),{name:'Stranger',email:'stranger@example.com',role:'USER',active:true}))});
it('prevents learners reading another learner progress',async()=>{const db=env.authenticatedContext('learner',{email:'learner@example.com',email_verified:true}).firestore();await assertFails(getDoc(doc(db,'users','other','progress','java')))});
it('prevents learners editing curriculum and settings',async()=>{const db=env.authenticatedContext('learner',{email:'learner@example.com',email_verified:true}).firestore();await assertFails(setDoc(doc(db,'tracks','new'),{title:'No'}));await assertFails(updateDoc(doc(db,'settings','app'),{visibility:'FULL'}))});
it('prevents learners changing their role',async()=>{const db=env.authenticatedContext('learner',{email:'learner@example.com',email_verified:true}).firestore();await assertFails(updateDoc(doc(db,'users','learner'),{role:'ADMIN'}))});
it('denies deactivated accounts',async()=>{const db=env.authenticatedContext('inactive',{email:'inactive@example.com',email_verified:true}).firestore();await assertFails(getDoc(doc(db,'tracks','java')))});
it('allows admins to manage curriculum',async()=>{const db=env.authenticatedContext('admin').firestore();await assertSucceeds(setDoc(doc(db,'tracks','new'),{title:'Custom'}))});
it('hides public profiles in anonymized mode',async()=>{const db=env.authenticatedContext('learner',{email:'learner@example.com',email_verified:true}).firestore();await assertFails(getDoc(doc(db,'publicProfiles','other')))});
});
