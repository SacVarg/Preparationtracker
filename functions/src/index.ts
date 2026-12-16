import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();
const auth = getAuth();
const scrypt = promisify(scryptCallback);
const REGION = "asia-south1";
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const MIN_PASSWORD_LENGTH = 12;
const HASH_BYTES = 64;

function normalizeUsername(value: unknown): string {
  if (typeof value !== "string") throw new HttpsError("invalid-argument", "Enter a valid username.");
  const username = value.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    throw new HttpsError("invalid-argument", "Usernames must be 3–30 characters and use letters, numbers, dots, underscores or hyphens.");
  }
  return username;
}

function validatePassword(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length < MIN_PASSWORD_LENGTH || value.length > 128) {
    throw new HttpsError("invalid-argument", "Passwords must be between 12 and 128 characters.");
  }
}

async function hashPassword(password: string, salt = randomBytes(16).toString("hex")) {
  const derived = await scrypt(password, salt, HASH_BYTES) as Buffer;
  return { salt, passwordHash: derived.toString("hex"), passwordVersion: 1 };
}

async function passwordMatches(password: string, salt: string, expectedHex: string) {
  const actual = await scrypt(password, salt, HASH_BYTES) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

async function requireAdmin(uid: string) {
  const [adminDoc, userDoc] = await Promise.all([
    db.doc(`admins/${uid}`).get(),
    db.doc(`users/${uid}`).get()
  ]);
  if (!adminDoc.exists || !userDoc.exists || userDoc.data()?.active !== true) {
    throw new HttpsError("permission-denied", "Active administrator access is required.");
  }
}

function requireSignedIn(uid: string | undefined): asserts uid is string {
  if (!uid) throw new HttpsError("unauthenticated", "Please sign in again.");
}

/**
 * One-time conversion for the already-authenticated administrator.
 * The caller must already be signed in with the current Admin account.
 * This binds the username credential to the same Firebase UID.
 */
export const bootstrapAdminUsername = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  requireSignedIn(request.auth?.uid);
  const uid = request.auth.uid;
  const username = normalizeUsername(request.data?.username);
  validatePassword(request.data?.password);
  await requireAdmin(uid);

  const usernameRef = db.doc(`usernames/${username}`);
  const credentialRef = db.doc(`authCredentials/${uid}`);
  await db.runTransaction(async tx => {
    const [usernameDoc, credentialDoc] = await Promise.all([tx.get(usernameRef), tx.get(credentialRef)]);
    if (usernameDoc.exists && usernameDoc.data()?.uid !== uid) {
      throw new HttpsError("already-exists", "That username is already taken.");
    }
    if (credentialDoc.exists && credentialDoc.data()?.username !== username) {
      throw new HttpsError("failed-precondition", "This Admin account already has a username. Use the account recovery process.");
    }
    const hashed = await hashPassword(request.data.password);
    tx.set(usernameRef, { uid, createdAt: FieldValue.serverTimestamp() });
    tx.set(credentialRef, { username, ...hashed, mustChangePassword: false, updatedAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`users/${uid}`), { username, name: request.data?.displayName?.toString().trim().slice(0, 100) || username, role: "ADMIN", active: true }, { merge: true });
  });
  return { success: true };
});

/** Username/password sign-in. Password hashes are never returned to clients. */
export const signInWithUsername = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  const username = normalizeUsername(request.data?.username);
  if (typeof request.data?.password !== "string" || request.data.password.length > 128) {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }
  const usernameDoc = await db.doc(`usernames/${username}`).get();
  if (!usernameDoc.exists) throw new HttpsError("unauthenticated", "Invalid username or password.");
  const uid = usernameDoc.data()?.uid as string | undefined;
  if (!uid) throw new HttpsError("unauthenticated", "Invalid username or password.");
  const [credentialDoc, userDoc] = await Promise.all([
    db.doc(`authCredentials/${uid}`).get(),
    db.doc(`users/${uid}`).get()
  ]);
  if (!credentialDoc.exists || !userDoc.exists || userDoc.data()?.active !== true) {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }
  const credential = credentialDoc.data()!;
  const matches = await passwordMatches(request.data.password, credential.salt, credential.passwordHash);
  if (!matches) throw new HttpsError("unauthenticated", "Invalid username or password.");
  const token = await auth.createCustomToken(uid);
  return { token, mustChangePassword: credential.mustChangePassword === true };
});

/** Admin-only creation of a Firebase Auth account with no email address. */
export const createUsernameAccount = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  requireSignedIn(request.auth?.uid);
  await requireAdmin(request.auth.uid);
  const username = normalizeUsername(request.data?.username);
  validatePassword(request.data?.temporaryPassword);
  const name = typeof request.data?.name === "string" ? request.data.name.trim().slice(0, 100) : "";
  if (!name) throw new HttpsError("invalid-argument", "Enter the student's name.");
  const role = request.data?.role === "ADMIN" ? "ADMIN" : "USER";
  const usernameRef = db.doc(`usernames/${username}`);
  if ((await usernameRef.get()).exists) throw new HttpsError("already-exists", "That username is already taken.");

  const userRecord = await auth.createUser({ disabled: false });
  const uid = userRecord.uid;
  try {
    const hashed = await hashPassword(request.data.temporaryPassword);
    await db.runTransaction(async tx => {
      const existing = await tx.get(usernameRef);
      if (existing.exists) throw new HttpsError("already-exists", "That username is already taken.");
      tx.create(usernameRef, { uid, createdAt: FieldValue.serverTimestamp() });
      tx.create(db.doc(`authCredentials/${uid}`), {
        username, ...hashed, mustChangePassword: true, createdAt: FieldValue.serverTimestamp()
      });
      tx.create(db.doc(`users/${uid}`), {
        username, name, role, active: true, targetRole: "BACKEND", createdAt: FieldValue.serverTimestamp()
      });
      tx.create(db.doc(`publicProfiles/${uid}`), {
        displayName: name, initials: name.split(/\s+/).map((part: string) => part[0]).join("").slice(0, 2).toUpperCase()
      });
      if (role === "ADMIN") tx.create(db.doc(`admins/${uid}`), { createdAt: FieldValue.serverTimestamp() });
    });
  } catch (error) {
    await auth.deleteUser(uid).catch(() => undefined);
    throw error;
  }
  return { uid, username, role };
});

/** A signed-in user must change their temporary password before using the tracker. */
export const changeOwnPassword = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  requireSignedIn(request.auth?.uid);
  validatePassword(request.data?.newPassword);
  const uid = request.auth.uid;
  const credentialRef = db.doc(`authCredentials/${uid}`);
  const credentialDoc = await credentialRef.get();
  if (!credentialDoc.exists) throw new HttpsError("failed-precondition", "Username credentials are not configured.");
  const hashed = await hashPassword(request.data.newPassword);
  await credentialRef.update({ ...hashed, mustChangePassword: false, updatedAt: FieldValue.serverTimestamp() });
  return { success: true };
});

/** Admin-only account activation/deactivation and role changes. */
export const updateUsernameAccount = onCall({ region: REGION, enforceAppCheck: true }, async request => {
  requireSignedIn(request.auth?.uid);
  await requireAdmin(request.auth.uid);
  const targetUid = typeof request.data?.uid === "string" ? request.data.uid : "";
  if (!targetUid) throw new HttpsError("invalid-argument", "Missing account identifier.");
  if (targetUid === request.auth.uid && request.data?.active === false) {
    throw new HttpsError("failed-precondition", "You cannot deactivate your own Admin account.");
  }
  const patch: Record<string, unknown> = {};
  if (typeof request.data?.active === "boolean") patch.active = request.data.active;
  if (request.data?.role === "ADMIN" || request.data?.role === "USER") patch.role = request.data.role;
  if (!Object.keys(patch).length) throw new HttpsError("invalid-argument", "No valid account changes were supplied.");
  await db.doc(`users/${targetUid}`).update(patch);
  if (patch.role === "ADMIN") await db.doc(`admins/${targetUid}`).set({ createdAt: FieldValue.serverTimestamp() }, { merge: true });
  if (patch.role === "USER") await db.doc(`admins/${targetUid}`).delete();
  await auth.updateUser(targetUid, { disabled: patch.active === false });
  return { success: true };
});
