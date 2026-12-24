import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const FRONTEND = path.join(ROOT, 'frontend');
const DIST = path.join(ROOT, 'dist');

const REQUIRED_PUBLIC_FILES = [
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'sw.js',
  '_headers',
];

function copyDir(src, dest, skipFiles = new Set()) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipFiles.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath, skipFiles);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// 1. Clean dist/
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 2. Copy static web assets from frontend/ -> dist/
for (const file of REQUIRED_PUBLIC_FILES) {
  const src = path.join(FRONTEND, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required frontend file: frontend/${file}`);
  }
  fs.copyFileSync(src, path.join(DIST, file));
}
copyDir(path.join(FRONTEND, 'icons'), path.join(DIST, 'icons'));
copyDir(
  path.join(FRONTEND, 'js'),
  path.join(DIST, 'js'),
  new Set(['firebase-config.js', 'firebase-config.local.js']),
);

// 3. Generate dist/js/firebase-config.js from environment variables (or copy local file in dev)
const envConfig = {
  apiKey: process.env.FIREBASE_API_KEY || '',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.FIREBASE_PROJECT_ID || '',
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
  appId: process.env.FIREBASE_APP_ID || '',
  measurementId: process.env.FIREBASE_MEASUREMENT_ID || '',
};

const outConfigPath = path.join(DIST, 'js', 'firebase-config.js');
const localConfigPath = path.join(FRONTEND, 'js', 'firebase-config.js');

if (envConfig.apiKey && envConfig.projectId && envConfig.appId) {
  const content = `// Auto-generated at build time by backend/scripts/build.mjs
export const FIREBASE_CONFIG = ${JSON.stringify(envConfig, null, 2)};

export function isFirebaseConfigured() {
  return Boolean(
    FIREBASE_CONFIG &&
      FIREBASE_CONFIG.apiKey &&
      FIREBASE_CONFIG.projectId &&
      FIREBASE_CONFIG.appId &&
      !FIREBASE_CONFIG.apiKey.startsWith('YOUR_') &&
      !FIREBASE_CONFIG.projectId.startsWith('YOUR_'),
  );
}
`;
  fs.writeFileSync(outConfigPath, content, 'utf8');
  console.log('Generated dist/js/firebase-config.js from environment variables.');
} else if (process.env.NETLIFY === 'true') {
  throw new Error(
    'Missing required FIREBASE_API_KEY / FIREBASE_PROJECT_ID / FIREBASE_APP_ID environment variables on Netlify.',
  );
} else if (fs.existsSync(localConfigPath)) {
  fs.copyFileSync(localConfigPath, outConfigPath);
  console.log('Copied local frontend/js/firebase-config.js into dist/js/.');
} else {
  const fallback = `export const FIREBASE_CONFIG = {};
export function isFirebaseConfigured() { return false; }
`;
  fs.writeFileSync(outConfigPath, fallback, 'utf8');
  console.log('Generated unconfigured dist/js/firebase-config.js fallback.');
}

console.log('Build complete: frontend/ -> dist/');
