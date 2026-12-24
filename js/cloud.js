import { FIREBASE_CONFIG, isFirebaseConfigured } from './firebase-config.js';
import {
  sanitizeCategory,
  sanitizeExpense,
  sanitizeSettings,
  sanitizeString,
} from './state.js';

const SDK_VERSION = '11.6.1';
const APP_URL = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-app.js`;
const AUTH_URL = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-auth.js`;
const FS_URL = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-firestore.js`;

let fb = null; // { authMod, fsMod, auth, db, app }
let currentUser = null;
let unsubs = [];
let callbacks = {};
let initPromise = null;
let rulesAllowTime = true; // Auto-falls back to 8-field legacy doc if remote rules don't allow `time` yet

function pendingKey(kind, uid) {
  return `pocketry_pending_${kind}_${uid}`;
}

function readPendingSet(kind, uid) {
  if (!uid) return new Set();
  try {
    const raw = localStorage.getItem(pendingKey(kind, uid));
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writePendingSet(kind, uid, set) {
  if (!uid) return;
  try {
    if (set.size === 0) localStorage.removeItem(pendingKey(kind, uid));
    else localStorage.setItem(pendingKey(kind, uid), JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage errors
  }
}

export function markPendingUpsert(id, uid = currentUser?.uid) {
  if (!uid || !id) return;
  const up = readPendingSet('upserts', uid);
  up.add(String(id));
  writePendingSet('upserts', uid, up);
  const del = readPendingSet('deletes', uid);
  if (del.delete(String(id))) writePendingSet('deletes', uid, del);
}

export function clearPendingUpsert(id, uid = currentUser?.uid) {
  if (!uid || !id) return;
  const up = readPendingSet('upserts', uid);
  if (up.delete(String(id))) writePendingSet('upserts', uid, up);
}

export function markPendingDelete(id, uid = currentUser?.uid) {
  if (!uid || !id) return;
  const del = readPendingSet('deletes', uid);
  del.add(String(id));
  writePendingSet('deletes', uid, del);
  const up = readPendingSet('upserts', uid);
  if (up.delete(String(id))) writePendingSet('upserts', uid, up);
}

export function clearPendingDelete(id, uid = currentUser?.uid) {
  if (!uid || !id) return;
  const del = readPendingSet('deletes', uid);
  if (del.delete(String(id))) writePendingSet('deletes', uid, del);
}

function hasPendingSettings(uid) {
  if (!uid) return false;
  try {
    return localStorage.getItem(pendingKey('settings', uid)) === '1';
  } catch {
    return false;
  }
}

function setPendingSettings(pending, uid = currentUser?.uid) {
  if (!uid) return;
  try {
    if (pending) localStorage.setItem(pendingKey('settings', uid), '1');
    else localStorage.removeItem(pendingKey('settings', uid));
  } catch {
    // Ignore storage errors
  }
}

export function clearPendingQueues(uid) {
  if (!uid) return;
  try {
    localStorage.removeItem(pendingKey('upserts', uid));
    localStorage.removeItem(pendingKey('deletes', uid));
    localStorage.removeItem(pendingKey('settings', uid));
  } catch {
    // Ignore storage errors
  }
}

function cleanExpenseDoc(e, includeTime = true) {
  const s = sanitizeExpense(e);
  if (!s) return null;
  const data = {
    amount: s.amount,
    place: s.place,
    category: s.category,
    date: s.date,
    payment: s.payment,
    note: s.note,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
  if (includeTime) data.time = s.time || '';
  return {
    id: s.id,
    data,
  };
}

function cleanCategoryDoc(c, idx = 0) {
  const s = sanitizeCategory(c, idx);
  if (!s) return null;
  return {
    id: s.id,
    data: {
      name: s.name,
      emoji: s.emoji,
      color: s.color,
      order: Math.max(0, Math.min(10000, Math.round(Number(s.order) || idx))),
    },
  };
}

function cleanSettingsDoc(settings) {
  const s = sanitizeSettings(settings);
  return {
    currency: s.currency,
    monthlyBudget: s.monthlyBudget,
    theme: s.theme,
    lastBackupAt: s.lastBackupAt,
    installDismissed: s.installDismissed,
    hideAmounts: s.hideAmounts,
    updatedAt: Date.now(),
  };
}

function mapUser(user) {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email || '',
    displayName: sanitizeString(user.displayName || (user.email ? user.email.split('@')[0] : 'Account'), 40),
    photoURL: user.photoURL || '',
  };
}

/**
 * Translate Firebase Auth error codes to clean, safe user-facing messages
 * without leaking internal details or enumerating whether an email exists.
 */
export function friendlyAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. Please try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try logging in instead.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    case 'auth/network-request-failed':
      return 'Network error — please check your internet connection.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in window was closed before finishing.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Console → Authentication → Settings.';
    case 'auth/operation-not-allowed':
      return 'Enable Email/Password & Google providers in Firebase Console → Authentication.';
    default:
      return 'Authentication failed. Please check your details and try again.';
  }
}

function clearListeners() {
  for (const u of unsubs) {
    try {
      u();
    } catch {
      // Ignore cleanup errors
    }
  }
  unsubs = [];
}

function emitStatus(status, extra = {}) {
  if (typeof callbacks.onStatusChange === 'function') {
    callbacks.onStatusChange({ status, user: currentUser, ...extra });
  }
}

export function getCloudUser() {
  return currentUser;
}

export function isCloudReady() {
  return Boolean(fb && isFirebaseConfigured());
}

export function isCloudConfigured() {
  return isFirebaseConfigured();
}

export async function initCloud(cbs = {}) {
  callbacks = cbs;
  if (!isFirebaseConfigured()) {
    emitStatus('unconfigured');
    return { configured: false };
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      emitStatus('connecting');
      const [appMod, authMod, fsMod] = await Promise.all([
        import(APP_URL),
        import(AUTH_URL),
        import(FS_URL),
      ]);

      const app = appMod.initializeApp(FIREBASE_CONFIG);
      const auth = authMod.getAuth(app);
      let db;
      try {
        db = fsMod.initializeFirestore(app, {
          localCache: fsMod.persistentLocalCache({
            tabManager: fsMod.persistentMultipleTabManager(),
          }),
        });
      } catch {
        db = fsMod.getFirestore(app);
      }

      fb = { authMod, fsMod, auth, db, app };

      try {
        await authMod.getRedirectResult(auth);
      } catch {
        // Ignore empty/cancelled redirect
      }

      authMod.onAuthStateChanged(auth, async (user) => {
        clearListeners();
        currentUser = mapUser(user);

        if (!currentUser) {
          emitStatus('signed_out', { message: '' });
          callbacks.onSignedOut?.();
          return;
        }

        emitStatus('syncing', { message: '' });
        try {
          await user.getIdToken();
        } catch {
          // Proceed with cached token if offline
        }
        if (typeof callbacks.onSignedIn === 'function') {
          await callbacks.onSignedIn(currentUser);
        }
        // Attach listeners if onSignedIn didn't already attach them
        if (unsubs.length === 0) attachListeners(currentUser.uid);
      });

      return { configured: true };
    } catch {
      initPromise = null;
      emitStatus('error', { message: 'Could not reach Firebase right now.' });
      return { configured: true };
    }
  })();

  return initPromise;
}

function attachListeners(uid) {
  if (!fb || !currentUser || currentUser.uid !== uid) return;
  const { fsMod, db } = fb;

  const expCol = fsMod.collection(db, 'users', uid, 'expenses');
  const catCol = fsMod.collection(db, 'users', uid, 'categories');
  const settingsRef = fsMod.doc(db, 'users', uid, 'meta', 'settings');

  unsubs.push(
    fsMod.onSnapshot(
      expCol,
      (snap) => {
        if (!currentUser || currentUser.uid !== uid) return;
        const list = [];
        snap.forEach((d) => {
          const clean = sanitizeExpense({ id: d.id, ...d.data() });
          if (clean) list.push(clean);
        });
        callbacks.onExpensesSnapshot?.(list, { fromCache: snap.metadata.fromCache });
        emitStatus(snap.metadata.fromCache ? 'offline' : 'synced', { message: '' });
      },
      (err) => {
        const code = err?.code || 'unknown';
        const msg =
          code === 'permission-denied'
            ? 'Sync blocked (permission-denied). Confirm Firestore Rules are published and refresh.'
            : code === 'unavailable'
              ? 'Server temporarily unavailable — offline copy is safe.'
              : `Sync paused (${code}). Tap Sync Now to retry.`;
        emitStatus('error', { message: msg });
      },
    ),
  );

  unsubs.push(
    fsMod.onSnapshot(
      catCol,
      (snap) => {
        if (!currentUser || currentUser.uid !== uid) return;
        const list = [];
        snap.forEach((d) => {
          const clean = sanitizeCategory({ id: d.id, ...d.data() });
          if (clean) list.push(clean);
        });
        if (list.length > 0) callbacks.onCategoriesSnapshot?.(list);
      },
      () => {},
    ),
  );

  unsubs.push(
    fsMod.onSnapshot(
      settingsRef,
      (snap) => {
        if (!currentUser || currentUser.uid !== uid) return;
        if (snap.exists()) {
          callbacks.onSettingsSnapshot?.(sanitizeSettings(snap.data()));
        }
      },
      () => {},
    ),
  );
}

export async function signUpWithEmail(name, email, password) {
  if (!fb) throw new Error('Cloud server is not connected yet. Add your Firebase config in js/firebase-config.js.');
  const { authMod, auth } = fb;
  const cleanName = sanitizeString(name, 40);
  const cleanEmail = sanitizeString(email, 120);
  const cred = await authMod.createUserWithEmailAndPassword(auth, cleanEmail, password);
  if (cleanName && cred.user) {
    try {
      await authMod.updateProfile(cred.user, { displayName: cleanName });
    } catch {
      // Non-fatal
    }
    currentUser = mapUser(cred.user);
  }
  return currentUser;
}

export async function signInWithEmail(email, password) {
  if (!fb) throw new Error('Cloud server is not connected yet. Add your Firebase config in js/firebase-config.js.');
  const { authMod, auth } = fb;
  const cleanEmail = sanitizeString(email, 120);
  const cred = await authMod.signInWithEmailAndPassword(auth, cleanEmail, password);
  currentUser = mapUser(cred.user);
  return currentUser;
}

export async function sendPasswordReset(email) {
  if (!fb) throw new Error('Cloud server is not connected yet. Add your Firebase config in js/firebase-config.js.');
  const { authMod, auth } = fb;
  await authMod.sendPasswordResetEmail(auth, sanitizeString(email, 120));
}

export async function signInWithGoogle() {
  if (!fb) throw new Error('Cloud server is not connected yet. Add your Firebase config in js/firebase-config.js.');
  const { authMod, auth } = fb;
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await authMod.signInWithPopup(auth, provider);
  } catch (err) {
    if (err?.code === 'auth/popup-blocked') {
      await authMod.signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

export async function signOutCloud() {
  clearListeners();
  currentUser = null;
  if (!fb) return;
  await fb.authMod.signOut(fb.auth);
}

export async function pushExpense(expense) {
  if (!fb || !currentUser) return;
  const uid = currentUser.uid;
  const cleanWithTime = cleanExpenseDoc(expense, rulesAllowTime);
  if (!cleanWithTime) return;
  const { fsMod, db } = fb;
  const ref = fsMod.doc(db, 'users', uid, 'expenses', cleanWithTime.id);
  try {
    await fsMod.setDoc(ref, cleanWithTime.data);
    clearPendingUpsert(cleanWithTime.id, uid);
  } catch (err) {
    if (err?.code === 'permission-denied' && rulesAllowTime) {
      const legacy = cleanExpenseDoc(expense, false);
      if (legacy) {
        await fsMod.setDoc(ref, legacy.data);
        rulesAllowTime = false;
        clearPendingUpsert(legacy.id, uid);
        return;
      }
    }
    throw err;
  }
}

export async function pushExpensesBatch(expenses) {
  if (!fb || !currentUser || !expenses.length) return;
  const uid = currentUser.uid;
  const { fsMod, db } = fb;
  const chunkSize = 400;
  const writeChunk = async (slice, includeTime) => {
    const batch = fsMod.writeBatch(db);
    const ids = [];
    for (const exp of slice) {
      const clean = cleanExpenseDoc(exp, includeTime);
      if (!clean) continue;
      batch.set(fsMod.doc(db, 'users', uid, 'expenses', clean.id), clean.data);
      ids.push(clean.id);
    }
    await batch.commit();
    ids.forEach((id) => clearPendingUpsert(id, uid));
  };
  for (let i = 0; i < expenses.length; i += chunkSize) {
    const slice = expenses.slice(i, i + chunkSize);
    try {
      await writeChunk(slice, rulesAllowTime);
    } catch (err) {
      if (err?.code === 'permission-denied' && rulesAllowTime) {
        await writeChunk(slice, false);
        rulesAllowTime = false;
      } else {
        throw err;
      }
    }
  }
}

export async function removeExpense(id) {
  if (!fb || !currentUser || !id) return;
  const uid = currentUser.uid;
  const { fsMod, db } = fb;
  await fsMod.deleteDoc(fsMod.doc(db, 'users', uid, 'expenses', String(id)));
  clearPendingDelete(String(id), uid);
}

export async function pushCategory(category, idx = 0) {
  if (!fb || !currentUser) return;
  const clean = cleanCategoryDoc(category, idx);
  if (!clean) return;
  const { fsMod, db } = fb;
  await fsMod.setDoc(fsMod.doc(db, 'users', currentUser.uid, 'categories', clean.id), clean.data);
}

export async function pushCategoriesBatch(categories) {
  if (!fb || !currentUser || !categories.length) return;
  const { fsMod, db } = fb;
  const batch = fsMod.writeBatch(db);
  categories.forEach((cat, idx) => {
    const clean = cleanCategoryDoc(cat, idx);
    if (!clean) return;
    batch.set(fsMod.doc(db, 'users', currentUser.uid, 'categories', clean.id), clean.data);
  });
  await batch.commit();
}

export async function removeCategory(id) {
  if (!fb || !currentUser || !id) return;
  const { fsMod, db } = fb;
  await fsMod.deleteDoc(fsMod.doc(db, 'users', currentUser.uid, 'categories', String(id)));
}

export async function pushSettings(settings) {
  if (!fb || !currentUser) return;
  const uid = currentUser.uid;
  setPendingSettings(true, uid);
  const { fsMod, db } = fb;
  await fsMod.setDoc(
    fsMod.doc(db, 'users', uid, 'meta', 'settings'),
    cleanSettingsDoc(settings),
  );
  setPendingSettings(false, uid);
}

export async function clearCloudExpenses() {
  if (!fb || !currentUser) return;
  const { fsMod, db } = fb;
  const col = fsMod.collection(db, 'users', currentUser.uid, 'expenses');
  const snap = await fsMod.getDocs(col);
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = fsMod.writeBatch(db);
    for (const d of docs.slice(i, i + 400)) {
      batch.delete(d.ref);
    }
    await batch.commit();
  }
}

export async function replaceCloudData({ expenses, categories, settings }) {
  if (!fb || !currentUser) return;
  await clearCloudExpenses();
  await pushExpensesBatch(expenses);
  await pushCategoriesBatch(categories);
  await pushSettings(settings);
}

/**
 * Sync the current user's own local-partitioned items up to their own Firestore path.
 * Never reads from guest scope automatically — prevents cross-user leakage on shared devices!
 */
export async function syncOwnScopeToCloud(userExpenses, userCategories, userSettings) {
  if (!fb || !currentUser) return { uploaded: 0, deleted: 0 };
  const { fsMod, db, auth } = fb;
  const uid = currentUser.uid;
  rulesAllowTime = true; // Re-probe `time` field support on explicit/reconnect sync
  emitStatus('syncing', { message: '' });

  // Refresh auth token before syncing so rules always receive a fresh UID claim
  if (auth.currentUser) {
    try {
      await auth.currentUser.getIdToken(true);
    } catch {
      // Proceed if offline
    }
  }

  const getDocsFresh = (ref) =>
    typeof fsMod.getDocsFromServer === 'function' ? fsMod.getDocsFromServer(ref) : fsMod.getDocs(ref);
  const getDocFresh = (ref) =>
    typeof fsMod.getDocFromServer === 'function' ? fsMod.getDocFromServer(ref) : fsMod.getDoc(ref);

  const expCol = fsMod.collection(db, 'users', uid, 'expenses');
  let cloudExpSnap;
  try {
    cloudExpSnap = await getDocsFresh(expCol);
  } catch {
    cloudExpSnap = await fsMod.getDocs(expCol);
  }
  const cloudExpMap = new Map();
  cloudExpSnap.forEach((d) => {
    const clean = sanitizeExpense({ id: d.id, ...d.data() });
    if (clean) cloudExpMap.set(clean.id, clean);
  });

  // 1. Flush genuinely pending local deletes (never resurrect items deleted on another device!)
  const pendingDeletes = readPendingSet('deletes', uid);
  let deleted = 0;
  for (const id of Array.from(pendingDeletes)) {
    try {
      if (cloudExpMap.has(id)) {
        await fsMod.deleteDoc(fsMod.doc(db, 'users', uid, 'expenses', id));
        cloudExpMap.delete(id);
        deleted += 1;
      }
      clearPendingDelete(id, uid);
    } catch {
      // Keep in pendingDeletes to retry on next reconnect
    }
  }

  // 2. Flush genuinely pending local creates/edits using Last-Write-Wins (updatedAt)
  const pendingUpserts = readPendingSet('upserts', uid);
  const localById = new Map((userExpenses || []).map((e) => [e.id, e]));
  const toUpload = [];
  for (const id of Array.from(pendingUpserts)) {
    const localExp = localById.get(id);
    if (!localExp) {
      clearPendingUpsert(id, uid);
      continue;
    }
    const cloudExp = cloudExpMap.get(id);
    if (!cloudExp || (Number(localExp.updatedAt) || 0) >= (Number(cloudExp.updatedAt) || 0)) {
      toUpload.push(localExp);
      cloudExpMap.set(id, localExp);
    } else {
      // Server already has a newer edit from another device
      clearPendingUpsert(id, uid);
    }
  }
  let uploaded = 0;
  if (toUpload.length > 0) {
    try {
      await pushExpensesBatch(toUpload);
      uploaded = toUpload.length;
    } catch {
      // Keep pending flags intact to retry on next reconnect
    }
  }

  // 3. Push fresh authoritative expense list to UI + IndexedDB
  const stillPendingDeletes = readPendingSet('deletes', uid);
  const mergedExpenses = Array.from(cloudExpMap.values()).filter((e) => !stillPendingDeletes.has(e.id));
  callbacks.onExpensesSnapshot?.(mergedExpenses, { fromCache: false });

  // 4. Sync fresh categories & settings from server
  const catCol = fsMod.collection(db, 'users', uid, 'categories');
  try {
    const cloudCatSnap = await getDocsFresh(catCol);
    const cloudCats = [];
    cloudCatSnap.forEach((d) => {
      const clean = sanitizeCategory({ id: d.id, ...d.data() });
      if (clean) cloudCats.push(clean);
    });
    if (cloudCats.length === 0 && (userCategories || []).length > 0) {
      await pushCategoriesBatch(userCategories);
    } else if (cloudCats.length > 0) {
      callbacks.onCategoriesSnapshot?.(cloudCats);
    }
  } catch {
    // Non-fatal
  }

  const settingsRef = fsMod.doc(db, 'users', uid, 'meta', 'settings');
  try {
    if (hasPendingSettings(uid)) {
      await pushSettings(userSettings);
    } else {
      const settingsSnap = await getDocFresh(settingsRef);
      if (!settingsSnap.exists()) {
        await pushSettings(userSettings);
      } else {
        callbacks.onSettingsSnapshot?.(sanitizeSettings(settingsSnap.data()));
      }
    }
  } catch {
    // Non-fatal
  }

  // Re-attach real-time listeners cleanly so Sync Now always recovers from a stopped listener
  clearListeners();
  attachListeners(uid);
  emitStatus('synced', { message: '' });
  return { uploaded, deleted };
}
