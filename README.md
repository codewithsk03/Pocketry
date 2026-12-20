# Pocketry — Private Multi-User Budget & Expense Tracker (PWA)

A clean, fast, offline-ready **Progressive Web App (PWA)** to track your monthly budget, remaining balance, Last Month Recap (Top 3 biggest spends), and daily expenses by **date, place, and category** — with **multi-user Login / Sign Up** and strict per-user privacy.

## Features
- **Multi-User Login & Sign Up (Firebase Auth)**: Email/Password signup & login, Forgot Password reset email, and **Continue with Google**.
- **Strict Per-User Privacy (Cloud + Device)**:
  - Cloud data is strictly isolated under `/users/{uid}/...` in Firestore and locked by `firestore.rules` (`request.auth.uid == userId`).
  - Local device cache (`IndexedDB` & `localStorage`) is partitioned per account (`PocketryDB_u_<uid>` vs `PocketryDB_guest`). Signing out lets you wipe the local offline cache so even on a shared phone or laptop nobody else can see your data.
- **Monthly Budget Focus & Last Month Recap**: Live **Monthly Limit / Spent / Remaining / Safe to spend/day** hero card + **Last Month Recap** with Target vs Spent and **Top 3 Biggest Spends**.
- **Daily Log, Search, Filters & Offline SVG Charts**: Date-grouped daily totals, custom categories, Donut & Daily Bar charts, CSV export, and JSON backup/restore.
- **Privacy Toggle (`👁`)**: One tap masks every ₹ figure as `••••`.
- **Warm Ivory & Espresso Gold** Light/Dark mode + installable on Android & Desktop via Chrome.

## Run Locally (`D:\kharchabook`)
```powershell
cd D:\kharchabook
node start-server.js
```
Open `http://127.0.0.1:4173` in Chrome.

## Connect Firebase (Multi-User Cloud Server)
1. In **[Firebase Console](https://console.firebase.google.com/)**, create/open your project:
   - **Authentication → Sign-in method**: Enable **Email/Password** and **Google**.
   - **Authentication → Settings → Authorized domains**: Add `localhost`, `127.0.0.1`, and your deployed Netlify/Vercel domain (no `https://`).
   - **Firestore Database → Create database** (Production mode).
2. Paste your `firebaseConfig` into `D:\kharchabook\js\firebase-config.js`.
3. Paste `D:\kharchabook\firestore.rules` into **Firestore → Rules → Publish** (or run `npx -y firebase-tools@latest deploy --only firestore:rules`).
4. Deploy the folder to **[Netlify Drop](https://app.netlify.com/drop)** (note: `_headers` applies strict CSP & security headers automatically!) so you and others can open the HTTPS link and install it from Chrome on phone & laptop.
