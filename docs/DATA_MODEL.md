# Firestore data model

```mermaid
erDiagram
  ADMINS ||--o{ INVITES : manages
  INVITES ||--o| USERS : authorizes
  USERS ||--o{ PROGRESS : owns
  USERS ||--o{ ACTIVITY : records
  USERS ||--|| USER_STATS : summarizes
  USERS ||--o| PLANS : schedules
  USERS ||--o| PUBLIC_PROFILES : publishes
  TRACKS }o--|| SETTINGS : configured_by
  USERS { string name string email string role boolean active }
  PROGRESS { map topicStatus string trackId }
  USER_STATS { number overallPercent number hoursTotal number streak }
  TRACKS { string title string slug array modules array milestones }
  SETTINGS { string visibility map defaultPlans }
```

`users/{uid}/progress/{trackId}` stores private notes and topic status. `userStats/{uid}` is the cohort-safe aggregate and must not contain email or notes. `publicProfiles/{uid}` is separately protected by visibility rules.
