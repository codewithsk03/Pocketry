# Backend Directory

Serverless endpoints, build script, local dev server, and automated unit tests (zero `npm install`).

- `functions/scan-receipt.mjs` — Netlify serverless proxy for Gemini 3.8 Flash receipt scanning (`store: false`, `429/5xx` failover to `gemini-3.5-flash-lite`).
- `functions/lib/redis.mjs` — Fail-open Upstash Redis REST client for 24h cache-aside JSON responses and SHA-256 IP rate limiting.
- `scripts/build.mjs` — Copies `frontend/` → `dist/` and synthesizes `dist/js/firebase-config.js` from environment variables.
- `dev-server.js` — Loopback-only local server (`127.0.0.1:4173`) with strict file allowlist and matching security headers.
- `tests/` — Built-in Node.js test suites (`state.test.mjs`, `redis.test.mjs`, `ocr-date.test.mjs`).

## Run Tests
```bash
node --test backend/tests/*.test.mjs
```
