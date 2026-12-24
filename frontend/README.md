# Frontend Directory (Web PWA)

Zero-dependency HTML5, CSS3, and Vanilla ES Modules powering `https://pocketry.netlify.app/`.

- `index.html` — App shell, navigation, and modal markup.
- `styles.css` — Warm Ivory / Espresso / Gold design tokens, Dark Mode, responsive mobile/desktop layout, and floating Today's Spend widget.
- `manifest.webmanifest` — Installable PWA metadata & maskable icons.
- `sw.js` — Service Worker (`network-first` for code, `cache-first` for icons/images). **Always bump `CACHE_NAME` when modifying frontend files.**
- `_headers` — Production HTTP security headers (CSP, HSTS, COOP, CORP, etc.).
- `js/` — Modular client code (`app.js`, `state.js`, `db.js`, `cloud.js`, `charts.js`, `image-editor.js`, `ocr.js`).
