import {initializeApp} from 'firebase/app';
import {getAuth,GoogleAuthProvider,connectAuthEmulator} from 'firebase/auth';
import {initializeFirestore,persistentLocalCache,persistentMultipleTabManager,connectFirestoreEmulator} from 'firebase/firestore';
const e=import.meta.env;const c={apiKey:e.VITE_FIREBASE_API_KEY,authDomain:e.VITE_FIREBASE_AUTH_DOMAIN,projectId:e.VITE_FIREBASE_PROJECT_ID,storageBucket:e.VITE_FIREBASE_STORAGE_BUCKET,messagingSenderId:e.VITE_FIREBASE_MESSAGING_SENDER_ID,appId:e.VITE_FIREBASE_APP_ID};
export const configured=Boolean(c.apiKey&&c.authDomain&&c.projectId&&c.appId);const app=initializeApp(configured?c:{apiKey:'demo',authDomain:'demo.local',projectId:'demo'});export const auth=getAuth(app);export const googleProvider=new GoogleAuthProvider();export const db=initializeFirestore(app,{localCache:persistentLocalCache({tabManager:persistentMultipleTabManager()})});
if(e.VITE_USE_FIREBASE_EMULATORS==='true'){connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});connectFirestoreEmulator(db,'127.0.0.1',8080)}
