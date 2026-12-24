# Database Directory

Contains Cloud Firestore security rules, schema documentation, and environment variable references.

- `firestore.rules` — Strict default-deny CEL rules for `/users/{uid}/expenses`, `/categories`, and `/meta/settings`.
- `SCHEMA.md` — Detailed field constraints, device-local IndexedDB/`localStorage` keys, and optional Upstash Redis key TTLs.
- `ENV_SETUP.md` — Secret-free list of build-time and runtime environment variable names.

## Deploying Rules
From the repository root (uses `firebase.json`):
```bash
firebase deploy --only firestore:rules
```
