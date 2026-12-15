# Backend Preparation Tracker

A static React SPA for a backend-learning cohort. Designed for GitHub Pages and Firebase Authentication + Cloud Firestore on the free Spark plan. No Cloud Functions, server processes, service accounts, or billing-required features.

## Architecture

- React + TypeScript + Vite, Tailwind CSS, React Router, TanStack Query and Recharts dependencies.
- Firebase modular SDK for Google/email authentication and Firestore; persistent local Firestore cache is enabled.
- Firestore Security Rules are the authorization boundary; client role checks only control navigation.
- GitHub Actions builds and deploys `dist/` to GitHub Pages on pushes to `main`.

See [docs/PLAN.md](docs/PLAN.md) and [docs/DATA_MODEL.md](docs/DATA_MODEL.md).

## Local development

1. Install Node.js 22 and Java (Firebase Emulator Suite requirement).
2. Run `npm install`.
3. Copy `.env.example` to `.env.local` and fill in the Firebase web app config.
4. Start isolated local Auth + Firestore emulators: `npm run emulators`.
5. In another terminal run `npm run dev` with `VITE_USE_FIREBASE_EMULATORS=true`.
6. Run `npm test`, `npm run lint`, `npm run typecheck`, and `npm run build`.

Do not point emulator development at production data.

## Create a Firebase Spark project

1. In Firebase console create a project and keep it on the **Spark (free)** plan. No billing account or credit card is needed.
2. Add a Web app and copy its public config values into `.env.local` or GitHub Actions repository **Variables**. Required names are in `.env.example`: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`.
3. In Authentication → Sign-in method enable Google and Email/Password.
4. In Authentication → Settings → Authorized domains add `sacvarg.github.io`.
5. In Firestore Database create a database with production security rules (never test mode).
6. Deploy rules/indexes: `firebase login`, `firebase use --add`, then `firebase deploy --only firestore:rules,firestore:indexes`.

Firebase web config is public by design. Security depends on Firestore Rules, not config secrecy.

## GitHub Pages deployment

1. Push `main` to GitHub.
2. In Settings → Pages select **GitHub Actions** as the deployment source.
3. In Settings → Secrets and variables → Actions → Variables add every `VITE_FIREBASE_*` variable from `.env.example`. These are public web config values.
4. Push to `main`; workflow installs, lints, type-checks, tests, builds and deploys. Vite base is `/Preparationtracker/`.

## Bootstrap the first admin (manual, one time)

1. Configure Firebase Auth and Firestore, deploy `firestore.rules`, and deploy the app.
2. Sign in once with the intended owner Google account. Google sign-in supplies a verified email.
3. In Firebase console → Firestore create collection `admins` and a document whose ID is that user's exact Firebase Authentication UID. Document existence is the admin grant.
4. Create `users/{uid}` with `name`, `email`, `role: "ADMIN"`, `active: true`, `targetRole`, and `createdAt`, and `publicProfiles/{uid}` with `displayName` and `initials`. The UID is visible in Firebase Authentication.
5. Sign out and back in. Additional admin grants are created as `admins/{otherUid}` for registered cohort members.

Never make the `admins` collection client-writable by learners.

## Inviting learners

From Admin, add the learner's email and display name. The learner signs in with Google or creates an Email/Password account, verifies their email, and signs in again. Only an active invite authorizes profile creation. Deactivation sets `users/{uid}.active` to false; the Auth account remains but rules deny access. Password reset uses Firebase's forgot-password flow.

## Curriculum and custom tracks

The default editable curriculum lives in `seed/curriculum.json`. Admin import creates tracks whose slug is missing and does not overwrite existing documents. Curriculum embeds modules, topics and milestones to reduce reads. Custom curriculum should use the same shape and stable IDs; only admins can write `tracks`.

## Free-tier usage and quota safety

A typical dashboard/curriculum visit needs the profile, settings, a handful of track docs and the learner's progress docs. With eight tracks, expect roughly 10–20 document reads before cache hits. A 30-person cohort summary is approximately 30 aggregate reads plus optional public-profile reads. A topic change should batch its progress, activity and stats updates. Avoid broad realtime listeners. Persistent cache reduces repeat reads. Actual use varies with navigation and cache state; monitor Firebase usage.

If Firestore reports `resource-exhausted` / quota exceeded, show a friendly retry-later message. Spark has finite daily quotas and no uptime guarantee.

## Rules deployment and tests

Run `npm test` for calculation tests and `npm run test:rules` for emulator-backed rules tests. Deploy rules manually with `firebase deploy --only firestore:rules,firestore:indexes`; no service account is stored here.

## Current implementation status

This is a greenfield starter implementation. Full curriculum CRUD, cohort charts and robust anonymized cohort view, per-user timeline plan editing, complete stats recalculation, comprehensive rules tests and activity feed remain follow-up work. Do not use for a real cohort until the rules test suite and deployment configuration have been verified in your Firebase project.
