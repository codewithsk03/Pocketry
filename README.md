# Pocketry

[![CI Syntax & Unit Tests](https://github.com/codewithsk03/Pocketry/actions/workflows/ci.yml/badge.svg)](https://github.com/codewithsk03/Pocketry/actions/workflows/ci.yml)
[![Build Android Home Widget APK](https://github.com/codewithsk03/Pocketry/actions/workflows/build-android-apk.yml/badge.svg)](https://github.com/codewithsk03/Pocketry/actions/workflows/build-android-apk.yml)
[![Live Demo](https://img.shields.io/badge/demo-pocketry.netlify.app-2a1f17?style=flat)](https://pocketry.netlify.app/)
[![Cost](https://img.shields.io/badge/stack-%E2%82%B90%2Fmonth-166534?style=flat)](#tech-stack)

**Pocketry** is a privacy-first, multi-user personal expense tracking platform delivered as both an **installable Progressive Web App (PWA)** and a **~802 KB native Android Home Screen Widget APK** — built with zero frontend frameworks and deployed on a **₹0/month** stack.

- **Live Web App (PWA):** https://pocketry.netlify.app/
- **Android APK (Home Screen Widget):** Available via [GitHub Actions Builds](https://github.com/codewithsk03/Pocketry/actions) *(artifact: `Pocketry-Widget-APK`)*

---

## Key Features
- **Monthly Budget & Hero Card:** Live spent total, monthly limit, remaining balance, safe-to-spend/day guidance, and dynamic time-of-day greeting.
- **Last Month Recap:** Automatically compares the prior month's budget vs actual spend and highlights the **Top 3 biggest spending merchants**.
- **Daily Expense Log & Payment Time:** Full Add/Edit/Delete (with Undo toast), actual **payment time** tracking (`HH:MM` stored, `12h AM/PM` shown), same-day sorting, search, category/mode filters, and custom categories.
- **On-Device Screenshot Editor (Crop & Hide):** 8-handle crop box + **destructive raster redaction brush** to permanently mask UPI IDs, phone numbers, and UTRs *before* scanning.
- **Hybrid AI Vision + Offline OCR Scanner:** Primary **Gemini 3.8 Flash** receipt extraction via a secure stateless serverless function (`store: false`, auto-failover to `gemini-3.5-flash-lite`) with automatic fallback to on-device **Tesseract.js v5.1.1 WASM**.
- **Offline SVG Insights Charts:** Hand-written, razor-sharp Pie, Donut, Bar (Daily/Monthly), and Line (Daily/Monthly) charts displaying all **1–31 daily dates** (`8.9 KB raw`, zero charting libraries).
- **Floating Today's Spend Widget & Native Android Home Widget:** Device-local, color-coded daily spend tile (Green / Yellow / Red) both in-app and pinned directly on the Android home screen via a zero-dependency Kotlin `AppWidgetProvider` + origin-locked JS bridge.
- **Multi-User Cloud Sync & Offline Resilience:** Firebase Auth (Email/Password + Google OAuth on web) + Cloud Firestore (`asia-south1`) with per-UID IndexedDB partitioning, `getDocsFromServer` fresh pulls, Last-Write-Wins pending sync queue, and optimistic UI updates (**&lt;5 ms** render).
- **Privacy Mode & Themes:** One-tap `👁` toggle masks every amount as `••••` across charts and widgets; Warm Ivory/Espresso/Gold Light & Dark modes.
- **Backup & Export:** Prototype-pollution-safe JSON full backup/restore and CSV/Excel export with formula-injection neutralization (CWE-1236).

---

## System Architecture
```mermaid
flowchart LR
  Android["Android APK (~802 KB)<br/>WebView + Home Widget"] -->|JS Bridge| PWA["Web PWA<br/>Vanilla ES Modules"]
  PWA -->|IndexedDB| Local["Per-UID Local Cache"]
  PWA -->|onSnapshot / LWW| Firebase["Firebase Auth & Firestore<br/>(asia-south1 Mumbai)"]
  PWA -->|POST Image| Fn["Netlify Function<br/>scan-receipt.mjs"]
  Fn -->|Rate Limit & Cache| Redis["Upstash Redis<br/>(Optional, Fail-Open)"]
  Fn -->|store: false| Gemini["Gemini 3.8 Flash<br/>(+ 3.5-flash-lite failover)"]
```

---

## Tech Stack
- **Frontend / PWA:** HTML5, CSS3 (Custom Properties), Vanilla JS (ES Modules), HTML5 Canvas, Inline SVG, Service Worker (`network-first` code, `cache-first` assets), Web App Manifest
- **Local Persistence:** IndexedDB (per-UID partitioned) + `localStorage` fallback & device-only preferences
- **Cloud & Backend:** Firebase Authentication, Cloud Firestore (`asia-south1 Mumbai`) with strict CEL Security Rules, Netlify Functions (Node.js ESM)
- **AI & OCR:** Gemini Interactions API (`gemini-3.8-flash` / `gemini-3.5-flash-lite`, `store: false`) + Tesseract.js v5.1.1 WASM
- **In-Memory Cache & Rate Limit:** Upstash Redis REST API (optional, fail-open, zero deps — 24h JSON cache-aside + SHA-256 IP rate limiting)
- **Android Native Wrapper:** Kotlin, Android SDK (API 24–34, zero third-party deps), `WebView`, `AppWidgetProvider`, `RemoteViews`, `SharedPreferences`
- **CI/CD & Hosting:** Netlify Auto-Deploy + GitHub Actions CI (`node --test`, syntax checks, build verification) + cloud APK builds

---

## Security & Hardening
- Strict path-isolated **Firestore CEL rules** (`isOwner(uid)`, exact schema allowlists, ReDoS-safe regexes, immutable `createdAt`, default-deny root)
- Server-only **`GEMINI_API_KEY`** inside Netlify Functions with `POST`-only, `Origin` allowlist, MIME/size/base64 checks, and `store: false`
- **8 HTTP Security Headers:** Strict CSP (`object-src 'none'`, `frame-ancestors 'none'`, `'wasm-unsafe-eval'` scoped for WASM), `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `Permissions-Policy`, `COOP: same-origin-allow-popups`, `CORP`, and `HSTS`
- Full output escaping (`escapeHtml`), prototype-pollution-safe JSON parsing (`safeJsonParse`), CSV formula neutralization, and origin-locked Android `@JavascriptInterface` bridge

---

## Project Structure
```text
Pocketry/
├── frontend/               # Web PWA (HTML, CSS, ES Modules, SVG, SW, icons, _headers)
├── backend/
│   ├── functions/          # Serverless API (scan-receipt.mjs + lib/redis.mjs)
│   ├── scripts/build.mjs   # Builds frontend/ -> dist/ & injects Firebase env vars
│   ├── tests/              # Built-in Node.js unit tests (node --test)
│   └── dev-server.js       # Local loopback server (127.0.0.1:4173, strict allowlist)
├── database/
│   ├── firestore.rules     # Multi-tenant CEL security rules
│   ├── SCHEMA.md           # Firestore, local & Redis key schema
│   └── ENV_SETUP.md        # Environment variable names reference (no secrets)
├── mobile/
│   └── android/            # Zero-dep Kotlin WebView wrapper + Home Screen Widget APK
├── .github/workflows/      # CI syntax/test workflow + cloud APK build pipeline
├── CONTRIBUTING.md         # Folder conventions, test commands & security rules
├── firebase.json           # Points Firebase CLI to database/firestore.rules
└── netlify.toml            # Build, publish (dist/) & functions config
```

## Quick Start (Local Development — Zero `npm install`)
```bash
# 1. Start local loopback server at http://127.0.0.1:4173
node backend/dev-server.js

# 2. Run automated unit tests
node --test backend/tests/*.test.mjs

# 3. Build production dist/ bundle
node backend/scripts/build.mjs
```
See [database/ENV_SETUP.md](database/ENV_SETUP.md) for optional Firebase, Gemini, and Upstash Redis environment variable names.

## Deployment & Roadmap
- **Web PWA:** Auto-deployed on **Netlify** from `main` via `netlify.toml` (`node backend/scripts/build.mjs` → `dist/`, functions from `backend/functions/`).
- **Android APK:** Auto-compiled on **GitHub Actions** (`mobile/android/` → `Pocketry-Widget-APK` artifact).
- **Planned Enhancements:**
  - Sync optional `Personal Details` profile across devices (`/users/{uid}/meta/profile`)
  - Play Store-safe `Share-to-Pocketry` (`ACTION_SEND`) receipt import (zero SMS/Notification permissions)
  - Native Credential Manager Google Sign-In in the Android wrapper
  - Firebase App Check + Auth JWT verification + month-partitioned Firestore queries at scale

---

## License
Personal portfolio project. All rights reserved.
