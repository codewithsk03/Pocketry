# Contributing to Pocketry

Thanks for keeping Pocketry clean, fast, privacy-first, and zero-dependency!

## Directory Conventions
- `frontend/` — Web PWA assets (`index.html`, `styles.css`, `sw.js`, `js/`, `icons/`, `_headers`).
- `backend/functions/` — Stateless Netlify serverless endpoints (helper modules inside `backend/functions/lib/`).
- `backend/scripts/` — Build tooling (`build.mjs` copies `frontend/` → `dist/`).
- `backend/tests/` — Built-in Node.js test suite (`node --test`).
- `database/` — Firestore security rules (`firestore.rules`), schema doc (`SCHEMA.md`), and env reference (`ENV_SETUP.md`).
- `mobile/android/` — Zero-dependency Kotlin wrapper + native Home Screen Widget APK.

## Local Checks Before Pushing
```bash
# Run unit tests (no npm install required!)
node --test backend/tests/*.test.mjs

# Syntax check key modules
node --check frontend/js/app.js
node --check backend/functions/scan-receipt.mjs
node --check backend/functions/lib/redis.mjs

# Run local loopback dev server
node backend/dev-server.js
```

## Security Guidelines
- Never commit `.env*`, API keys, service accounts, `firebase-config.js`, CSV exports, or backup JSONs.
- Always bump `CACHE_NAME` in `frontend/sw.js` when editing frontend assets.
- Escape every dynamic string rendered into HTML/SVG via `escapeHtml()`.
- Keep `backend/functions/scan-receipt.mjs` stateless (`store: false`) with fail-open Redis calls.
