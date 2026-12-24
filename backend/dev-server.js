const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 4173;
const HOST = '127.0.0.1';
const ROOT = path.resolve(__dirname, '../frontend');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// Strict static asset allowlist — server scripts, rules, docs, and hidden files are never served
const ALLOWED_FILES = new Set([
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'sw.js',
  'js/app.js',
  'js/db.js',
  'js/state.js',
  'js/charts.js',
  'js/cloud.js',
  'js/firebase-config.js',
  'js/ocr.js',
  'js/image-editor.js',
  'icons/logo.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
]);

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://www.gstatic.com https://apis.google.com https://cdn.jsdelivr.net; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; font-src 'self'; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com wss://*.firebaseio.com https://www.gstatic.com https://cdn.jsdelivr.net https://tessdata.projectnaptha.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-XSS-Protection': '0',
  'Cache-Control': 'no-cache',
};

const server = http.createServer((req, res) => {
  const sendText = (code, msg) => {
    res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(msg);
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendText(405, 'Method Not Allowed');
  }

  let rawPath;
  try {
    rawPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    return sendText(400, 'Bad Request');
  }

  if (rawPath.includes('\0') || rawPath.includes('\\')) {
    return sendText(400, 'Bad Request');
  }

  const normalized = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
  if (!ALLOWED_FILES.has(normalized)) {
    return sendText(404, 'Not Found');
  }

  const resolved = path.resolve(ROOT, normalized);
  const rel = path.relative(ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return sendText(403, 'Forbidden');
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      return sendText(404, 'Not Found');
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
    });
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
});

server.on('error', () => {
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`Pocketry listening on http://${HOST}:${PORT}`);
});
