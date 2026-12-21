import {
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  safeJsonParse,
  sanitizeCategory,
  sanitizeExpense,
  sanitizeSettings,
} from './state.js';

const DB_VERSION = 1;
const SCOPE_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const LEGACY_DB_NAME = 'PocketryDB';
const LEGACY_LS_KEYS = ['pocketry_backup_v1', 'kharchabook_backup_v1'];

let activeScope = 'guest'; // 'guest' or sanitized Firebase UID
let dbInstance = null;
let dbNameCurrent = '';

function sanitizeScope(uid) {
  const s = String(uid ?? '').trim();
  return s && SCOPE_RE.test(s) ? `u_${s}` : 'guest';
}

function getDbName(scope = activeScope) {
  return `PocketryDB_${scope}`;
}

function getFallbackKey(scope = activeScope) {
  return `pocketry_backup_${scope}`;
}

function closeCurrentDB() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // Ignore
    }
    dbInstance = null;
    dbNameCurrent = '';
  }
}

/**
 * Switch the active local storage partition so every signed-in account has
 * completely isolated IndexedDB and localStorage data on shared devices.
 */
export function setActiveScope(uid = null) {
  const nextScope = uid ? sanitizeScope(uid) : 'guest';
  if (nextScope !== activeScope) {
    closeCurrentDB();
    activeScope = nextScope;
  }
  return activeScope;
}

export function getActiveScope() {
  return activeScope;
}

function openDB() {
  const targetName = getDbName(activeScope);
  if (dbInstance && dbNameCurrent === targetName) return Promise.resolve(dbInstance);
  closeCurrentDB();

  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB not supported'));
      return;
    }
    const req = indexedDB.open(targetName, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('expenses')) {
        const expStore = db.createObjectStore('expenses', { keyPath: 'id' });
        expStore.createIndex('date', 'date', { unique: false });
        expStore.createIndex('category', 'category', { unique: false });
      }
      if (!db.objectStoreNames.contains('categories')) {
        db.createObjectStore('categories', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      dbInstance = req.result;
      dbNameCurrent = targetName;
      resolve(dbInstance);
    };
    req.onerror = () => reject(req.error);
  });
}

function txPromise(storeName, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        let result;
        if (req && 'onsuccess' in req) {
          req.onsuccess = () => {
            result = req.result;
          };
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || req?.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

function writeFallback(data, scope = activeScope) {
  try {
    localStorage.setItem(getFallbackKey(scope), JSON.stringify(data));
  } catch {
    // Ignore quota errors
  }
}

function readFallback(scope = activeScope) {
  try {
    let raw = localStorage.getItem(getFallbackKey(scope));
    // Only guest scope may migrate legacy pre-multi-user localStorage data
    if (!raw && scope === 'guest') {
      for (const legKey of LEGACY_LS_KEYS) {
        const leg = localStorage.getItem(legKey);
        if (leg) {
          raw = leg;
          break;
        }
      }
    }
    if (!raw) return null;
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      expenses: Array.isArray(parsed.expenses)
        ? parsed.expenses.map(sanitizeExpense).filter(Boolean)
        : [],
      categories: Array.isArray(parsed.categories)
        ? parsed.categories.map(sanitizeCategory).filter(Boolean)
        : [],
      settings: sanitizeSettings(parsed.settings, DEFAULT_SETTINGS),
    };
  } catch {
    return null;
  }
}

function readLegacyIndexedDBOnce() {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open(LEGACY_DB_NAME);
    let existed = true;
    req.onupgradeneeded = () => {
      existed = false;
    };
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const db = req.result;
      if (!existed || !db.objectStoreNames.contains('expenses')) {
        db.close();
        if (!existed) {
          try {
            indexedDB.deleteDatabase(LEGACY_DB_NAME);
          } catch {
            // Ignore
          }
        }
        return resolve(null);
      }
      try {
        const tx = db.transaction(['expenses', 'categories', 'meta'], 'readonly');
        const out = { expenses: [], categories: [], settings: DEFAULT_SETTINGS };
        tx.objectStore('expenses').getAll().onsuccess = (e) => {
          out.expenses = (e.target.result || []).map(sanitizeExpense).filter(Boolean);
        };
        tx.objectStore('categories').getAll().onsuccess = (e) => {
          out.categories = (e.target.result || []).map(sanitizeCategory).filter(Boolean);
        };
        tx.objectStore('meta').get('settings').onsuccess = (e) => {
          out.settings = sanitizeSettings(e.target.result?.value, DEFAULT_SETTINGS);
        };
        tx.oncomplete = () => {
          db.close();
          resolve(out.expenses.length || out.categories.length ? out : null);
        };
        tx.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    };
  });
}

/**
 * Remove a specific user's local device cache (used on sign-out for shared device privacy).
 */
export async function clearScopeData(uid) {
  const scope = uid ? sanitizeScope(uid) : 'guest';
  if (scope === activeScope) closeCurrentDB();
  try {
    localStorage.removeItem(getFallbackKey(scope));
    localStorage.removeItem(getProfileFallbackKey(scope));
  } catch {
    // Ignore
  }
  if ('indexedDB' in window) {
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(getDbName(scope));
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }
}

export async function peekGuestExpenseCount() {
  try {
    const fb = readFallback('guest');
    if (fb?.expenses?.length) return fb.expenses.length;
    if (!('indexedDB' in window)) return 0;
    return await new Promise((resolve) => {
      const req = indexedDB.open(getDbName('guest'));
      let existed = true;
      req.onupgradeneeded = () => {
        existed = false;
      };
      req.onerror = () => resolve(0);
      req.onsuccess = () => {
        const db = req.result;
        if (!existed || !db.objectStoreNames.contains('expenses')) {
          db.close();
          if (!existed) {
            try {
              indexedDB.deleteDatabase(getDbName('guest'));
            } catch {
              // Ignore
            }
          }
          return resolve(0);
        }
        const tx = db.transaction('expenses', 'readonly');
        const countReq = tx.objectStore('expenses').count();
        countReq.onsuccess = () => {
          const count = countReq.result || 0;
          db.close();
          resolve(count);
        };
        countReq.onerror = () => {
          db.close();
          resolve(0);
        };
      };
    });
  } catch {
    return 0;
  }
}

export async function readGuestExpensesForMigration() {
  const fb = readFallback('guest');
  if (fb?.expenses?.length) return fb.expenses;
  if (!('indexedDB' in window)) return [];
  return new Promise((resolve) => {
    const req = indexedDB.open(getDbName('guest'));
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('expenses')) {
        db.close();
        return resolve([]);
      }
      const tx = db.transaction('expenses', 'readonly');
      tx.objectStore('expenses').getAll().onsuccess = (e) => {
        const list = (e.target.result || []).map(sanitizeExpense).filter(Boolean);
        db.close();
        resolve(list);
      };
      tx.onerror = () => {
        db.close();
        resolve([]);
      };
    };
  });
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persisted) {
      const already = await navigator.storage.persisted();
      if (already) return { persisted: true };
      if (navigator.storage.persist) {
        const granted = await navigator.storage.persist();
        return { persisted: Boolean(granted) };
      }
    }
  } catch {
    // Ignore
  }
  return { persisted: false };
}

export async function getStorageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      return {
        usage: est.usage || 0,
        quota: est.quota || 0,
      };
    }
  } catch {
    // Ignore
  }
  return { usage: 0, quota: 0 };
}

export async function loadAllData() {
  try {
    let expenses = ((await txPromise('expenses', 'readonly', (s) => s.getAll())) || [])
      .map(sanitizeExpense)
      .filter(Boolean);
    let categories = ((await txPromise('categories', 'readonly', (s) => s.getAll())) || [])
      .map(sanitizeCategory)
      .filter(Boolean);
    const settingsRow = await txPromise('meta', 'readonly', (s) => s.get('settings'));
    let settings = sanitizeSettings(settingsRow?.value, DEFAULT_SETTINGS);

    if (categories.length === 0) {
      const fallback = readFallback(activeScope);
      if (fallback?.categories?.length || fallback?.expenses?.length) {
        categories = fallback.categories.length
          ? fallback.categories
          : DEFAULT_CATEGORIES.map((c, idx) => ({ ...c, order: idx }));
        expenses = fallback.expenses || [];
        settings = sanitizeSettings(fallback.settings, settings);
        await replaceAllData({ expenses, categories, settings });
      } else if (activeScope === 'guest') {
        const legacy = await readLegacyIndexedDBOnce();
        if (legacy) {
          expenses = legacy.expenses;
          categories = legacy.categories.length
            ? legacy.categories
            : DEFAULT_CATEGORIES.map((c, idx) => ({ ...c, order: idx }));
          settings = sanitizeSettings(legacy.settings, settings);
          await replaceAllData({ expenses, categories, settings });
        } else {
          categories = DEFAULT_CATEGORIES.map((c, idx) => ({ ...c, order: idx }));
          await saveCategoriesBulk(categories);
        }
      } else {
        categories = DEFAULT_CATEGORIES.map((c, idx) => ({ ...c, order: idx }));
        await saveCategoriesBulk(categories);
      }
    } else {
      const defMap = new Map(DEFAULT_CATEGORIES.map((c) => [c.id, c]));
      let updated = false;
      categories = categories.map((c) => {
        const def = defMap.get(c.id);
        if (def && c.color !== def.color) {
          updated = true;
          return { ...c, color: def.color };
        }
        return c;
      });
      if (updated) await saveCategoriesBulk(categories);
    }

    categories.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    return { expenses, categories, settings, usingFallback: false };
  } catch {
    const fb = readFallback(activeScope);
    return {
      expenses: fb?.expenses || [],
      categories: fb?.categories?.length ? fb.categories : [...DEFAULT_CATEGORIES],
      settings: sanitizeSettings(fb?.settings, DEFAULT_SETTINGS),
      usingFallback: true,
    };
  }
}

export async function saveExpense(expense) {
  try {
    await txPromise('expenses', 'readwrite', (s) => s.put(expense));
  } catch {
    // Fallback handled by mirror
  }
}

export async function saveExpensesBulk(expenses) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('expenses', 'readwrite');
      const store = tx.objectStore('expenses');
      for (const e of expenses) store.put(e);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export async function deleteExpenseById(id) {
  try {
    await txPromise('expenses', 'readwrite', (s) => s.delete(id));
  } catch {
    // Ignore
  }
}

export async function saveCategory(category) {
  try {
    await txPromise('categories', 'readwrite', (s) => s.put(category));
  } catch {
    // Ignore
  }
}

export async function saveCategoriesBulk(categories) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('categories', 'readwrite');
      const store = tx.objectStore('categories');
      for (const c of categories) store.put(c);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export async function deleteCategoryById(id) {
  try {
    await txPromise('categories', 'readwrite', (s) => s.delete(id));
  } catch {
    // Ignore
  }
}

export async function saveSettings(settings) {
  try {
    await txPromise('meta', 'readwrite', (s) => s.put({ key: 'settings', value: settings }));
  } catch {
    // Ignore
  }
}

function getProfileFallbackKey(scope = activeScope) {
  return `pocketry_profile_${scope}`;
}

export async function loadProfile() {
  const empty = { name: '', email: '', phone: '', age: '', photo: '' };
  try {
    const row = await txPromise('meta', 'readonly', (s) => s.get('profile'));
    if (row?.value && typeof row.value === 'object') {
      return { ...empty, ...row.value };
    }
  } catch {
    // Fall back to localStorage below
  }
  try {
    const raw = localStorage.getItem(getProfileFallbackKey(activeScope));
    if (raw) {
      const parsed = safeJsonParse(raw);
      if (parsed && typeof parsed === 'object') return { ...empty, ...parsed };
    }
  } catch {
    // Ignore
  }
  return empty;
}

export async function saveProfile(profile) {
  const clean = {
    name: String(profile?.name ?? '').slice(0, 40),
    email: String(profile?.email ?? '').slice(0, 120),
    phone: String(profile?.phone ?? '').slice(0, 20),
    age: String(profile?.age ?? '').slice(0, 3),
    photo: typeof profile?.photo === 'string' && profile.photo.startsWith('data:image/') && profile.photo.length < 180000
      ? profile.photo
      : '',
  };
  try {
    localStorage.setItem(getProfileFallbackKey(activeScope), JSON.stringify(clean));
  } catch {
    // Ignore quota errors
  }
  try {
    await txPromise('meta', 'readwrite', (s) => s.put({ key: 'profile', value: clean }));
  } catch {
    // Ignore
  }
  return clean;
}

export async function replaceAllData({ expenses, categories, settings }) {
  writeFallback({ expenses, categories, settings }, activeScope);
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['expenses', 'categories', 'meta'], 'readwrite');
    const es = tx.objectStore('expenses');
    const cs = tx.objectStore('categories');
    const ms = tx.objectStore('meta');
    es.clear();
    cs.clear();
    for (const e of expenses) es.put(e);
    for (const c of categories) cs.put(c);
    ms.put({ key: 'settings', value: settings });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllExpensesOnly() {
  try {
    await txPromise('expenses', 'readwrite', (s) => s.clear());
  } catch {
    // Ignore
  }
}

export function mirrorToFallback(state) {
  writeFallback(
    {
      expenses: state.expenses,
      categories: state.categories,
      settings: state.settings,
    },
    activeScope,
  );
}
