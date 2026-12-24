# Security Policy

Pocketry takes user privacy and data isolation seriously.

## Reporting a Vulnerability
If you discover a security issue (e.g. Firestore rule bypass, XSS, CSP gap, API abuse, or secret exposure), please report it privately to the repository owner via GitHub instead of opening a public issue containing exploit details.

## Built-In Protections
- **Multi-Tenant Isolation:** Path-isolated Firestore CEL rules (`database/firestore.rules`) enforce `isOwner(uid)` and strict schema validation.
- **Zero-Retention AI Scanning:** `backend/functions/scan-receipt.mjs` sends requests with `store: false`, server-only `GEMINI_API_KEY`, `POST`-only, origin checks, and MIME/size validation.
- **Privacy-Safe Caching:** Optional Upstash Redis stores SHA-256 hashed IP buckets and clean extracted JSON only (never raw images or IP addresses).
- **HTTP Hardening:** Strict CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `COOP: same-origin-allow-popups`, `CORP`, and `HSTS`.
- **Android Bridge Isolation:** `PocketryAndroid` `@JavascriptInterface` validates `https://pocketry.netlify.app` on every call; cleartext HTTP and file access are disabled.
