# Implementation plan

## Inspection
- The repository is empty (GitHub root contents returned 404: empty repository).
- No existing application, README, build files, or tests need preservation.

## Build plan
1. Scaffold a root-level React + TypeScript + Vite app with Tailwind, HashRouter, TanStack Query, Recharts, Vitest, Firebase modular SDK, emulator configuration, and a GitHub Pages workflow.
2. Define the Firestore collections and deny-by-default rules; add emulator rules tests.
3. Implement invite-gated authentication/profile bootstrap and admin workflows.
4. Add pure, tested progress, milestone, streak, timeline, projection, and stats functions; ship editable JSON curriculum and idempotent import.
5. Build learner dashboard, curriculum progress editing, timeline/plans, and cohort aggregate dashboard.
6. Build admin curriculum/invite/settings/export workflows; harden accessibility and document deployment.

## Assumptions and security notes
- The initial administrator is bootstrapped manually by creating `admins/{uid}` in the Firebase console after their first Google sign-in; profile bootstrap permits this one-time uninvited bootstrap only when the admin document already exists. This avoids an insecure client-side admin claim.
- Email/password accounts must have a verified email before profile creation. Google sign-in uses Firebase's verified provider email.
- Firestore rules are authoritative. UI role checks are only for navigation and are never security controls.
- A user can create their own profile only when an active invite matches their verified, lowercased email, or when their UID is already manually bootstrapped as an admin.
- Public profile names are exposed only in FULL visibility; ANONYMIZED mode permits only owner/admin reads. Aggregate userStats remain cohort-readable and contain no email or notes.
- Curriculum uses embedded arrays in one document per track. Progress is stored per user/track; dashboard summaries are separate aggregate documents.
- Default plans are inherited from settings until a user writes an override.
- GitHub Pages deployment requires repository Actions variables for the Firebase web config. The Firebase project, Auth providers, authorized domains, and rules deployment are owner-managed setup steps.
- Emulator rules tests and all client tests run in CI; no production Firebase credentials are needed for CI tests.
- The free Spark plan has finite quotas and no guaranteed availability. The app will surface quota errors and avoid unnecessary listeners.
- Admin actions requiring trusted privileged account creation are deliberately excluded: invites authorize self-registration; Firebase handles account creation and password resets.
- No Cloud Functions, App Hosting, paid extensions, or billing-required services will be introduced.
