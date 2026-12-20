# Pocketry

**Pocketry** is a personal daily and monthly expense tracking web application (Progressive Web App) designed to make budgeting simple, private, and clear across both mobile and desktop devices.

## Key Features
- **Monthly Budget Overview:** Track your monthly spending limit, amount spent so far, remaining balance, and daily safe-to-spend guidance at a glance.
- **Last Month Recap:** Automatically reviews the previous month's target versus actual spend and highlights the **Top 3 biggest spending places**.
- **Daily Expense Log:** Record expenses by date, amount, merchant/place, category, payment mode (`UPI`, `Cash`, `Card`, `Bank`, `Wallet`), and optional notes — grouped cleanly by day with daily totals.
- **Custom Categories:** Includes default categories with icons and allows creating or removing custom categories.
- **Search, Filters & Sorting:** Quickly search by place, note, category, or amount, and filter by category, payment mode, or date.
- **Spending Insights:** Offline-ready interactive SVG charts including a category breakdown donut chart, daily spending bar chart, top places ranking, payment mode split, and month-over-month comparison.
- **Multi-User Accounts & Privacy:** Supports Email/Password Sign Up & Log In, Password Reset, and Google Sign-In with strict per-user data isolation in both cloud storage and local browser storage.
- **Quick Privacy Toggle:** One-tap visibility toggle masks all monetary figures on screen as `••••`.
- **Light & Dark Themes:** Warm ivory and espresso-gold visual design with a dedicated dark mode and responsive mobile/desktop layout.
- **Installable PWA & Offline Support:** Works offline with local caching, persistent storage, CSV export, and JSON backup/restore.

## Tech Stack
- **Frontend:** HTML5, CSS3, Vanilla JavaScript (ES Modules)
- **Visualizations:** Custom inline SVG charts
- **Offline & Storage:** IndexedDB (per-user partitioned), Service Worker, Web App Manifest
- **Cloud & Auth Architecture:** Firebase Authentication & Cloud Firestore with strict per-user Security Rules
- **Security:** Content Security Policy (CSP), HTTP security headers, HTML/CSS/CSV sanitization, prototype-pollution-safe JSON parsing, and strict input validation
