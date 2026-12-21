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

function cleanExpenseDoc(e) {
  const s = sanitizeExpense(e);
  if (!s) return null;
  return {
    id: s.id,
    data: {
      amount: s.amount,
      place: s.place,
      category: s.category,
      date: s.date,
      payment: s.payment,
      note: s.note,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    },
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
  const clean = cleanExpenseDoc(expense);
  if (!clean) return;
  const { fsMod, db } = fb;
  await fsMod.setDoc(fsMod.doc(db, 'users', currentUser.uid, 'expenses', clean.id), clean.data);
}

export async function pushExpensesBatch(expenses) {
  if (!fb || !currentUser || !expenses.length) return;
  const { fsMod, db } = fb;
  const chunkSize = 400;
  for (let i = 0; i < expenses.length; i += chunkSize) {
    const batch = fsMod.writeBatch(db);
    for (const exp of expenses.slice(i, i + chunkSize)) {
      const clean = cleanExpenseDoc(exp);
      if (!clean) continue;
      batch.set(fsMod.doc(db, 'users', currentUser.uid, 'expenses', clean.id), clean.data);
    }
    await batch.commit();
  }
}

export async function removeExpense(id) {
  if (!fb || !currentUser || !id) return;
  const { fsMod, db } = fb;
  await fsMod.deleteDoc(fsMod.doc(db, 'users', currentUser.uid, 'expenses', String(id)));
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
  const { fsMod, db } = fb;
  await fsMod.setDoc(
    fsMod.doc(db, 'users', currentUser.uid, 'meta', 'settings'),
    cleanSettingsDoc(settings),
  );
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
  if (!fb || !currentUser) return { uploaded: 0 };
  const { fsMod, db, auth } = fb;
  const uid = currentUser.uid;
  emitStatus('syncing', { message: '' });

  // Refresh auth token before syncing so rules always receive a fresh UID claim
  if (auth.currentUser) {
    try {
      await auth.currentUser.getIdToken(true);
    } catch {
      // Proceed if offline
    }
  }

  const cloudExpSnap = await fsMod.getDocs(fsMod.collection(db, 'users', uid, 'expenses'));
  const cloudExpIds = new Set(cloudExpSnap.docs.map((d) => d.id));
  const missingExps = userExpenses.filter((e) => !cloudExpIds.has(e.id));
  if (missingExps.length > 0) await pushExpensesBatch(missingExps);

  const cloudCatSnap = await fsMod.getDocs(fsMod.collection(db, 'users', uid, 'categories'));
  const cloudCatIds = new Set(cloudCatSnap.docs.map((d) => d.id));
  const missingCats = userCategories.filter((c) => !cloudCatIds.has(c.id));
  if (missingCats.length > 0) await pushCategoriesBatch(missingCats);

  const settingsSnap = await fsMod.getDoc(fsMod.doc(db, 'users', uid, 'meta', 'settings'));
  if (!settingsSnap.exists()) {
    await pushSettings(userSettings);
  }

  // Re-attach real-time listeners cleanly so Sync Now always recovers from a stopped listener
  clearListeners();
  attachListeners(uid);
  emitStatus('synced', { message: '' });
  return { uploaded: missingExps.length };
}
