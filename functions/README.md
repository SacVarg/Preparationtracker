# BackendTrack username authentication

This service provides username/password authentication without requiring an email address. Passwords are salted and hashed with Node.js scrypt; plaintext passwords are never stored in Firestore. Firebase Admin SDK creates custom tokens and provisions Auth accounts with no email.

## Important deployment prerequisites

1. Enable **Firebase App Check** for the web app and configure its provider before enforcing App Check on callable functions. Until configured, callable requests will be rejected.
2. Install Firebase CLI and authenticate with an account that has Firebase project admin permissions.
3. From the repository root, run `cd functions && npm install && npm run build`.
4. Deploy only after reviewing the application changes and Firestore rules: `firebase deploy --only functions`.

## Migration flow

- The existing administrator signs in using the current working method one final time.
- The app calls `bootstrapAdminUsername` while that Firebase session is active. It verifies the existing `admins/{uid}` document and writes username credentials against the **same UID**.
- The next login uses `signInWithUsername`, which returns a Firebase custom token. The app signs in with `signInWithCustomToken`.
- Admins create student accounts through `createUsernameAccount`. The service creates an Auth user without an email and marks the temporary password for mandatory change.
- A student must call `changeOwnPassword` before the app grants access to the tracker.

## Firestore collections

- `usernames/{normalizedUsername}`: username-to-UID index; clients must not read or write it.
- `authCredentials/{uid}`: salted password hash and migration flags; clients must not read or write it.
- `users/{uid}`: public account profile and role, managed by trusted functions for provisioning/role changes.

Do not add client read/write rules for `authCredentials` or `usernames`. Firebase Admin SDK bypasses Firestore rules. Keep `admins/{uid}` as the authoritative administrator allowlist.

## Security notes

- Usernames are case-insensitive, 3–30 characters.
- Passwords must be at least 12 characters.
- Deploy App Check and add abuse monitoring/rate limiting before public rollout. Callable functions are exposed endpoints; App Check is required here.
- The frontend must use the callable functions, never read password hashes or username index documents.
- The current email/Google registration UI and Firestore rules still need to be migrated in the frontend change. Do not deploy this service alone as a completed login replacement.
