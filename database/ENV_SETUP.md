# Environment Variables Reference (Names Only)

Configure these inside **Netlify → Site configuration → Environment variables**.
Never commit real secret values to Git.

## Build-Time Variables (Firebase Web Config — Public Project Identifiers)
| Variable | Purpose |
| --- | --- |
| `FIREBASE_API_KEY` | Firebase Web app identifier |
| `FIREBASE_AUTH_DOMAIN` | Auth domain (`<project>.firebaseapp.com`) |
| `FIREBASE_PROJECT_ID` | Firebase project ID |
| `FIREBASE_STORAGE_BUCKET` | Firebase storage bucket |
| `FIREBASE_MESSAGING_SENDER_ID` | Messaging sender ID |
| `FIREBASE_APP_ID` | Firebase Web app ID |
| `FIREBASE_MEASUREMENT_ID` | Analytics measurement ID (optional) |

## Runtime Secret Variables (Server-Only — Mark as Secret!)
| Variable | Purpose | Required? |
| --- | --- | --- |
| `GEMINI_API_KEY` | Google AI Studio key for Gemini 3.8 Flash receipt scanning | Optional (falls back to on-device Tesseract WASM) |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis HTTPS REST URL (`ap-south-1` Mumbai recommended) | Optional (fail-open cache & rate limiter) |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST Bearer token | Optional (fail-open cache & rate limiter) |

## Optional Rate-Limit Overrides
| Variable | Default | Purpose |
| --- | --- | --- |
| `SCAN_RATE_LIMIT_PER_MIN` | `8` | Max AI scan requests per hashed IP per minute |
| `SCAN_RATE_LIMIT_PER_DAY` | `30` | Max AI scan requests per hashed IP per day |
