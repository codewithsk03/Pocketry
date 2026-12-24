import {
  buildTimestampFromDateTime,
  CURRENCIES,
  DEFAULT_CATEGORIES,
  downloadTextFile,
  EMOJI_SUGGESTIONS,
  escapeHtml,
  expensesToCSV,
  formatDateHeading,
  formatMoney,
  formatMonthLabel,
  getCurrentTime24,
  getDaysInMonth,
  getExpenseDisplayTime,
  getExpenseTime24,
  getMonthKey,
  getTodayISO,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CATEGORIES,
  MAX_IMPORT_EXPENSES,
  pad2,
  safeJsonParse,
  sanitizeAmount,
  sanitizeCategory,
  sanitizeColor,
  sanitizeDate,
  sanitizeExpense,
  sanitizePayment,
  sanitizeSettings,
  sanitizeString,
  sanitizeTime,
  uid,
} from './state.js';
import {
  clearAllExpensesOnly,
  clearScopeData,
  deleteCategoryById,
  deleteExpenseById,
  getStorageEstimate,
  loadAllData,
  loadProfile,
  mirrorToFallback,
  peekGuestExpenseCount,
  readGuestExpensesForMigration,
  replaceAllData,
  requestPersistentStorage,
  saveCategory,
  saveExpense,
  saveProfile,
  saveSettings,
  setActiveScope,
} from './db.js';
import {
  clearCloudExpenses,
  friendlyAuthError,
  initCloud,
  isCloudConfigured,
  pushCategory,
  pushExpense,
  pushExpensesBatch,
  pushSettings,
  removeCategory,
  removeExpense,
  replaceCloudData,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  signOutCloud,
  signUpWithEmail,
  syncOwnScopeToCloud,
} from './cloud.js';
import { renderDailyBarChart, renderLineChart, renderPieChart } from './charts.js';
import { scanPaymentScreenshot } from './ocr.js';
import { cancelImageEditor, isImageEditorOpen, openImageEditor } from './image-editor.js';

function getNow() {
  return new Date();
}

const initialNow = getNow();
let lastSeenDayISO = getTodayISO();
let lastSeenGreeting = getGreetingBase();

const state = {
  view: 'home',
  year: initialNow.getFullYear(),
  month: initialNow.getMonth(), // 0-indexed
  expenses: [],
  categories: [...DEFAULT_CATEGORIES],
  settings: {
    currency: '₹',
    monthlyBudget: 0,
    theme: 'light',
    lastBackupAt: null,
    installDismissed: false,
    hideAmounts: false,
  },
  profile: {
    name: '',
    email: '',
    phone: '',
    age: '',
    photo: '',
  },
  charts: {
    barMode: 'daily', // independent: 'daily' | 'monthly'
    lineMode: 'daily', // independent: 'daily' | 'monthly'
  },
  filters: {
    query: '',
    category: 'all',
    payment: 'all',
    sort: 'newest',
    dayDate: '',
  },
  storage: {
    persisted: false,
    usage: 0,
    quota: 0,
    usingFallback: false,
  },
  cloud: {
    status: 'unconfigured', // unconfigured | connecting | signed_out | syncing | synced | offline | error
    user: null,
    message: '',
    guestPendingCount: 0,
  },
  deferredInstallPrompt: null,
  lastDeleted: null,
};

const VIEW_TITLES = {
  home: 'Overview',
  history: 'Daily Log',
  insights: 'Insights',
  settings: 'Settings & Backup',
};

const $ = (sel) => document.querySelector(sel);

function getCategoryMap() {
  return new Map(state.categories.map((c) => [c.id, c]));
}

function getCategory(id) {
  return getCategoryMap().get(id) || { id: 'other', name: 'Other', emoji: '📦', color: '#64748b' };
}

function getMonthExpenses(year = state.year, month = state.month) {
  const key = getMonthKey(year, month);
  return state.expenses.filter((e) => e.date && e.date.startsWith(key));
}

function getPrevMonthExpenses() {
  const d = new Date(state.year, state.month - 1, 1);
  return getMonthExpenses(d.getFullYear(), d.getMonth());
}

function sumAmounts(list) {
  return list.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
}

function groupByDate(list) {
  const map = new Map();
  for (const e of list) {
    if (!map.has(e.date)) map.set(e.date, []);
    map.get(e.date).push(e);
  }
  const dates = [...map.keys()].sort((a, b) => b.localeCompare(a));
  return dates.map((date) => {
    const items = map.get(date).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { date, items, total: sumAmounts(items) };
  });
}

function buildCategoryBreakdown(list) {
  const totals = new Map();
  for (const e of list) {
    const prev = totals.get(e.category) || { total: 0, count: 0 };
    prev.total += Number(e.amount) || 0;
    prev.count += 1;
    totals.set(e.category, prev);
  }
  return [...totals.entries()]
    .map(([id, info]) => {
      const cat = getCategory(id);
      return { ...cat, total: info.total, count: info.count };
    })
    .sort((a, b) => b.total - a.total);
}

function buildDailySeries(list) {
  const daysInMonth = getDaysInMonth(state.year, state.month);
  const byDay = new Map();
  for (const e of list) {
    const dayNum = Number(e.date.split('-')[2]);
    byDay.set(dayNum, (byDay.get(dayNum) || 0) + (Number(e.amount) || 0));
  }
  const todayISO = getTodayISO();
  const monthShort = new Date(state.year, state.month, 1).toLocaleDateString('en-IN', { month: 'short' });
  const series = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${state.year}-${pad2(state.month + 1)}-${pad2(d)}`;
    series.push({
      day: d,
      label: String(d),
      fullLabel: `${d} ${monthShort} ${state.year}`,
      date: iso,
      total: byDay.get(d) || 0,
      isToday: iso === todayISO,
      highlight: iso === todayISO,
    });
  }
  return series;
}

function buildMonthlySeries(count = 12) {
  const liveNow = getNow();
  const liveKey = getMonthKey(liveNow.getFullYear(), liveNow.getMonth());
  const byMonth = new Map();
  for (const e of state.expenses) {
    if (!e.date || e.date.length < 7) continue;
    const key = e.date.slice(0, 7);
    byMonth.set(key, (byMonth.get(key) || 0) + (Number(e.amount) || 0));
  }
  const series = [];
  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(state.year, state.month - i, 1);
    const key = getMonthKey(dt.getFullYear(), dt.getMonth());
    const shortMon = dt.toLocaleDateString('en-IN', { month: 'short' });
    const fullLabel = dt.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    series.push({
      label: shortMon,
      fullLabel,
      monthKey: key,
      date: `${key}-01`,
      total: byMonth.get(key) || 0,
      highlight: key === liveKey || (dt.getFullYear() === state.year && dt.getMonth() === state.month),
    });
  }
  return series;
}

function buildTopPlaces(list, limit = 8) {
  const map = new Map();
  for (const e of list) {
    const key = (e.place || 'Unknown').trim().toLowerCase();
    const cur = map.get(key) || {
      name: (e.place || 'Unknown').trim(),
      total: 0,
      count: 0,
      category: e.category || 'other',
    };
    cur.total += Number(e.amount) || 0;
    cur.count += 1;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.total - a.total).slice(0, limit);
}

function renderLastMonthRecap(prevList, budget, cur) {
  const prevDate = new Date(state.year, state.month - 1, 1);
  const prevLabel = formatMonthLabel(prevDate.getFullYear(), prevDate.getMonth());
  const prevShort = prevLabel.split(' ')[0].slice(0, 3);
  const prevTotal = sumAmounts(prevList);

  if (prevList.length === 0) {
    return `
      <div class="card recap-card">
        <div class="card-header" style="margin-bottom:6px">
          <h3 class="card-title">Last Month Recap · ${escapeHtml(prevLabel)}</h3>
          ${budget > 0 ? `<span class="pill-tag">Target: ${escapeHtml(formatMoney(budget, cur))}</span>` : ''}
        </div>
        <p class="muted" style="margin:0;font-size:0.86rem">
          No expenses logged for ${escapeHtml(prevLabel)} yet. Once you track a month, its target status and your <strong>Top 3 biggest spends</strong> will show here automatically.
        </p>
      </div>
    `;
  }

  const top3 = buildTopPlaces(prevList, 3);
  const hasBudget = budget > 0;
  const diff = hasBudget ? budget - prevTotal : 0;
  const usedPct = hasBudget ? Math.min(100, Math.round((prevTotal / budget) * 100)) : 0;
  const isOver = hasBudget && prevTotal > budget;

  let statusPill = `<span class="recap-pill">${prevList.length} expense${prevList.length === 1 ? '' : 's'}</span>`;
  if (hasBudget) {
    statusPill = isOver
      ? `<span class="recap-pill over">Over by ${escapeHtml(fmtMoney(Math.abs(diff)))}</span>`
      : `<span class="recap-pill ok">Saved ${escapeHtml(fmtMoney(diff))}</span>`;
  }

  const top3Html = top3
    .map((p, i) => {
      const cat = getCategory(p.category);
      const col = sanitizeColor(cat.color);
      const pct = prevTotal > 0 ? Math.round((p.total / prevTotal) * 100) : 0;
      const bgTint = `${col}1a`;
      return `
        <div class="recap-top-item">
          <div class="recap-rank">${i + 1}</div>
          <div class="recap-emoji" style="background:${escapeHtml(bgTint)}">${escapeHtml(cat.emoji)}</div>
          <div class="recap-info">
            <div class="recap-place">${escapeHtml(p.name)}</div>
            <div class="recap-meta">${escapeHtml(cat.name)} · ${p.count} visit${p.count === 1 ? '' : 's'}</div>
          </div>
          <div class="recap-amt">
            <strong>${escapeHtml(fmtMoney(p.total))}</strong>
            <span>${pct}% of total</span>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="card recap-card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Last Month Recap · ${escapeHtml(prevLabel)}</h3>
          <div class="recap-sub">Target vs actual spending &amp; top 3 places you spent most</div>
        </div>
        <button type="button" class="card-link" data-action="prev-month">View ${escapeHtml(prevShort)} →</button>
      </div>

      <div class="recap-summary">
        <div class="recap-stat">
          <span>Target</span>
          <strong>${hasBudget ? escapeHtml(fmtMoney(budget)) : 'Not set'}</strong>
        </div>
        <div class="recap-stat">
          <span>Spent</span>
          <strong>${escapeHtml(fmtMoney(prevTotal))}</strong>
        </div>
        <div class="recap-stat-badge">
          ${statusPill}
        </div>
      </div>

      ${hasBudget ? `
        <div class="recap-bar-wrap">
          <div class="bar-track">
            <div class="bar-fill ${isOver ? 'over' : ''}" style="width:${Math.max(usedPct, 3)}%;background:${isOver ? 'var(--danger)' : usedPct >= 80 ? 'var(--honey)' : 'var(--success)'}"></div>
          </div>
          <span class="recap-pct">${usedPct}% of target used</span>
        </div>
      ` : ''}

      <div class="recap-top-head">Top 3 Biggest Spends</div>
      <div class="recap-top-list">
        ${top3Html}
      </div>
    </div>
  `;
}

function fmtMoney(amount, compact = false) {
  if (state.settings.hideAmounts) return '••••';
  return formatMoney(amount, state.settings.currency, compact);
}

function applyPrivacy() {
  const hidden = Boolean(state.settings.hideAmounts);
  document.documentElement.setAttribute('data-privacy', hidden ? 'hidden' : 'visible');
  const btn = $('#privacyToggleBtn');
  if (btn) {
    btn.title = hidden ? 'Show amounts' : 'Hide amounts';
    btn.setAttribute('aria-label', hidden ? 'Show amounts' : 'Hide amounts');
  }
}

let confirmResolver = null;

function closeConfirmModal(result = false) {
  $('#confirmModal')?.classList.add('hidden');
  if (confirmResolver) {
    const resolve = confirmResolver;
    confirmResolver = null;
    resolve(result);
  }
}

function openConfirmDialog({
  title = 'Confirm',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  requireText = '',
  altLabel = '',
}) {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    $('#confirmModalTitle').textContent = title;
    $('#confirmModalMessage').textContent = message;

    const okBtn = $('#confirmOkBtn');
    const cancelBtn = $('#confirmCancelBtn');
    const inputWrap = $('#confirmInputWrap');
    const inputEl = $('#confirmTextInput');
    const extraLeft = $('#confirmExtraLeft');

    okBtn.textContent = confirmLabel;
    okBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
    cancelBtn.textContent = cancelLabel;
    extraLeft.innerHTML = '';

    if (requireText) {
      inputWrap.classList.remove('hidden');
      $('#confirmInputLabel').textContent = `Type ${requireText} to confirm`;
      inputEl.value = '';
      inputEl.placeholder = requireText;
      okBtn.disabled = true;
      inputEl.oninput = () => {
        okBtn.disabled = inputEl.value.trim() !== requireText;
      };
      setTimeout(() => inputEl.focus(), 50);
    } else {
      inputWrap.classList.add('hidden');
      inputEl.oninput = null;
      okBtn.disabled = false;
    }

    if (altLabel) {
      const altBtn = document.createElement('button');
      altBtn.type = 'button';
      altBtn.className = 'btn btn-secondary';
      altBtn.textContent = altLabel;
      altBtn.onclick = () => closeConfirmModal('alt');
      extraLeft.appendChild(altBtn);
    }

    okBtn.onclick = () => closeConfirmModal(requireText ? inputEl.value.trim() === requireText : true);
    cancelBtn.onclick = () => closeConfirmModal(false);

    $('#confirmModal').classList.remove('hidden');
  });
}

function showToast(message, undoHandler = null) {
  const wrap = $('#toastWrap');
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  if (undoHandler) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-undo';
    btn.textContent = 'Undo';
    btn.addEventListener('click', () => {
      undoHandler();
      el.remove();
    });
    el.appendChild(btn);
  }
  wrap.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, undoHandler ? 5500 : 2800);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = $('#themeColorMeta');
  if (meta) meta.content = theme === 'dark' ? '#14100d' : '#2a1f17';
}

function updateSidebarAccount() {
  const box = $('#sidebarAccount');
  if (!box) return;
  const user = state.cloud.user;
  const prof = state.profile;
  const displayName = prof.name || user?.displayName || '';
  const displayEmail = prof.email || user?.email || '';
  const displayPhoto = prof.photo || user?.photoURL || '';
  if (!user && !displayName && !displayEmail && !displayPhoto) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  $('#sidebarAccountName').textContent = displayName || 'My Profile';
  $('#sidebarAccountEmail').textContent = displayEmail || (prof.phone || '');
  const av = $('#sidebarAccountAvatar');
  if (av) {
    if (displayPhoto) {
      av.innerHTML = `<img src="${escapeHtml(displayPhoto)}" alt="" referrerpolicy="no-referrer" />`;
    } else {
      av.textContent = (displayName || displayEmail || 'U').charAt(0).toUpperCase();
    }
  }
  // Hide sign-out button in sidebar chip when showing local-only profile (no cloud session)
  const signOutBtn = box.querySelector('[data-action="cloud-sign-out"]');
  if (signOutBtn) signOutBtn.classList.toggle('hidden', !user);
}

function showAuthAlert(msg, type = 'error') {
  const el = $('#authAlert');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = `auth-alert ${type === 'error' ? '' : type}`.trim();
  el.classList.remove('hidden');
}

function setAuthMode(mode = 'login') {
  const isSignup = mode === 'signup';
  document.querySelectorAll('.auth-tab').forEach((t) => {
    const active = t.dataset.authMode === mode;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  $('#loginForm')?.classList.toggle('hidden', isSignup);
  $('#signupForm')?.classList.toggle('hidden', !isSignup);
  showAuthAlert('');
}

function openAuthOverlay({ allowClose = false, mode = 'login', info = '' } = {}) {
  setAuthMode(mode);
  const configured = isCloudConfigured();
  $('#authCloseBtn')?.classList.toggle('hidden', !allowClose);
  if (info) {
    showAuthAlert(info, 'info');
  } else if (!configured) {
    showAuthAlert('Account sign-in is currently unavailable. Please try again shortly.', 'info');
  }
  $('#authOverlay')?.classList.remove('hidden');
}

function closeAuthOverlay() {
  $('#authOverlay')?.classList.add('hidden');
  showAuthAlert('');
}

function resetInMemoryData() {
  state.expenses = [];
  state.categories = DEFAULT_CATEGORIES.map((c, idx) => ({ ...c, order: idx }));
  state.settings = {
    currency: '₹',
    monthlyBudget: 0,
    theme: state.settings.theme || 'light',
    lastBackupAt: null,
    installDismissed: state.settings.installDismissed || false,
    hideAmounts: false,
  };
  state.profile = { name: '', email: '', phone: '', age: '', photo: '' };
  state.filters = { query: '', category: 'all', payment: 'all', sort: 'newest', dayDate: '' };
}

function updateStorageBadge() {
  updateSidebarAccount();
}

function renderCloudCard() {
  const { status, user, message, guestPendingCount } = state.cloud;

  if (user) {
    const initial = (user.displayName || user.email || 'U').charAt(0).toUpperCase();
    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Account</h3>
        </div>
        <div class="cloud-user-row">
          ${user.photoURL ? `<img src="${escapeHtml(user.photoURL)}" alt="" class="cloud-avatar" width="38" height="38" referrerpolicy="no-referrer" />` : `<div class="cloud-avatar fallback">${escapeHtml(initial)}</div>`}
          <div class="cloud-user-meta">
            <strong>${escapeHtml(user.displayName || 'Account')}</strong>
            <span>${escapeHtml(user.email || '')}</span>
          </div>
        </div>
        ${message ? `<p style="margin:8px 0 0;font-size:0.8rem;color:var(--danger)">${escapeHtml(message)}</p>` : ''}
        ${guestPendingCount > 0 ? `
          <div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:var(--accent-soft);font-size:0.82rem;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <span>Found <strong>${guestPendingCount}</strong> local entry${guestPendingCount === 1 ? '' : 'ies'} on this device.</span>
            <button type="button" class="btn btn-primary btn-sm" data-action="import-guest-data">Import to My Account</button>
          </div>` : ''}
        <div class="backup-buttons" style="margin-top:12px">
          <button type="button" class="btn btn-primary btn-sm" data-action="cloud-sync-now">Sync Now</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="cloud-sign-out">Sign Out</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header" style="margin-bottom:10px">
        <h3 class="card-title">Account</h3>
      </div>
      <div class="backup-buttons">
        <button type="button" class="btn btn-primary btn-sm" data-action="open-auth">Log In / Create Account</button>
        ${status !== 'unconfigured' ? `<button type="button" class="btn btn-secondary btn-sm" data-action="cloud-sign-in">Continue with Google</button>` : ''}
      </div>
    </div>
  `;
}

function updateInstallUI() {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const sidebarBtn = $('#sidebarInstallBtn');
  const banner = $('#installBanner');
  if (isStandalone) {
    sidebarBtn?.classList.add('hidden');
    banner?.classList.add('hidden');
    return;
  }
  // Always keep Install App button visible at the bottom of the sidebar
  sidebarBtn?.classList.remove('hidden');
  if (state.deferredInstallPrompt && !state.settings.installDismissed) {
    banner?.classList.remove('hidden');
  } else {
    banner?.classList.add('hidden');
  }
}

function updateOnlineUI() {
  const pill = $('#offlinePill');
  if (!pill) return;
  pill.classList.toggle('hidden', navigator.onLine);
}

function renderExpenseItem(e) {
  const cat = getCategory(e.category);
  const col = sanitizeColor(cat.color);
  const bgTint = `${col}1a`;
  const timeLabel = getExpenseDisplayTime(e);
  return `
    <button type="button" class="expense-item" data-edit-id="${escapeHtml(e.id)}">
      <div class="cat-avatar" style="background:${escapeHtml(bgTint)}">${escapeHtml(cat.emoji)}</div>
      <div class="exp-meta">
        <div class="exp-place">${escapeHtml(e.place)}</div>
        <div class="exp-sub">
          <span class="pill-tag" style="color:${escapeHtml(col)};background:${escapeHtml(bgTint)}">${escapeHtml(cat.name)}</span>
          <span class="pill-tag">${escapeHtml(e.payment || 'UPI')}</span>
          ${timeLabel ? `<span class="exp-time">${escapeHtml(timeLabel)}</span>` : ''}
          ${e.note ? `<span class="exp-note-inline">${escapeHtml(e.note)}</span>` : ''}
        </div>
      </div>
      <div class="exp-amount">${escapeHtml(fmtMoney(e.amount))}</div>
    </button>
  `;
}

function renderDayGroups(list) {
  const groups = groupByDate(list);
  return groups
    .map(
      (g) => `
      <div class="day-group">
        <div class="day-header">
          <span>${escapeHtml(formatDateHeading(g.date))}</span>
          <span class="day-header-total">${escapeHtml(fmtMoney(g.total))}</span>
        </div>
        <div class="expense-list">
          ${g.items.map(renderExpenseItem).join('')}
        </div>
      </div>`,
    )
    .join('');
}

function renderEmptyMonth() {
  const monthLabel = formatMonthLabel(state.year, state.month);
  return `
    <div class="card empty-state">
      <div class="empty-icon">📒</div>
      <h3>No expenses in ${escapeHtml(monthLabel)} yet</h3>
      <p>Start logging every daily expense with date, where you spent it, and category — everything stays safely on your device.</p>
      <div class="empty-actions">
        <button type="button" class="btn btn-primary" data-action="open-add">+ Add First Expense</button>
      </div>
    </div>
  `;
}

function renderCategoryBars(breakdown, total) {
  return breakdown
    .map((c) => {
      const pct = total > 0 ? Math.round((c.total / total) * 100) : 0;
      const col = sanitizeColor(c.color);
      return `
        <div class="cat-row">
          <div class="cat-row-top">
            <div class="cat-row-name">
              <span>${escapeHtml(c.emoji)}</span>
              <span>${escapeHtml(c.name)}</span>
              <span class="muted" style="font-size:0.76rem">(${c.count})</span>
            </div>
            <div class="cat-row-right">
              ${escapeHtml(fmtMoney(c.total))}
              <span>${pct}%</span>
            </div>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${Math.max(pct, 2)}%;background:${escapeHtml(col)}"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

function getGreetingBase() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'Good morning';
  if (hr >= 12 && hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function getFirstName() {
  const name = state.profile.name || state.cloud.user?.displayName;
  if (!name) return '';
  return sanitizeString(String(name).split(' ')[0], 20);
}

function getGreeting() {
  const base = getGreetingBase();
  const first = getFirstName();
  return first ? `${base}, ${first}` : base;
}

// Per-device ONLY flag (never synced to Firestore or shared across Phone/PC)
const STREAK_WIDGET_KEY = 'pocketry_streak_widget_enabled';

function isStreakWidgetEnabled() {
  try {
    return localStorage.getItem(STREAK_WIDGET_KEY) === '1';
  } catch {
    return false;
  }
}

function setStreakWidgetEnabled(enabled) {
  try {
    localStorage.setItem(STREAK_WIDGET_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

function shiftISODate(iso, deltaDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function computeExpenseStreak(expenses, todayISO) {
  const activeDates = new Set();
  for (const e of expenses || []) {
    if (e && typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
      activeDates.add(e.date);
    }
  }
  const loggedToday = activeDates.has(todayISO);

  // Current streak: starts from today if logged, otherwise yesterday (keeps streak alive until midnight)
  let streak = 0;
  let cursor = loggedToday ? todayISO : shiftISODate(todayISO, -1);
  while (cursor && activeDates.has(cursor) && streak < 3660) {
    streak += 1;
    cursor = shiftISODate(cursor, -1);
  }

  // Best streak across history
  let bestStreak = 0;
  let run = 0;
  let prev = '';
  const sortedDates = Array.from(activeDates).sort();
  for (const d of sortedDates) {
    run = prev && shiftISODate(prev, 1) === d ? run + 1 : 1;
    if (run > bestStreak) bestStreak = run;
    prev = d;
  }

  // Last 7 days mini-strip ending today
  const dayLetters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const week = [];
  for (let i = -6; i <= 0; i += 1) {
    const iso = shiftISODate(todayISO, i);
    const parts = iso.split('-');
    const dow = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).getDay();
    week.push({ iso, label: dayLetters[dow], done: activeDates.has(iso), isToday: i === 0 });
  }

  return { streak, bestStreak, loggedToday, week };
}

function getStreakMascotSvg(mood) {
  if (mood === 'hot') {
    return `<svg viewBox="0 0 40 40" width="32" height="32" aria-hidden="true">
      <path d="M21 4c1 5.5 6.8 8.3 8.5 14.5A10.2 10.2 0 1 1 10.2 21c0-4.7 2.8-8.1 5.2-10.3-.2 2.4.7 4 2.2 4.7C17 11.4 18.8 7.6 21 4Z" fill="#f3b64b"/>
      <path d="M20.5 14.5c.8 3.2 4.2 5 4.2 8.7a4.7 4.7 0 0 1-9.4 0c0-2.6 1.7-4.6 3.1-5.8-.1 1.3.4 2.1 1.2 2.4-.2-2 .2-3.7.9-5.3Z" fill="#fff0bd"/>
      <circle cx="17.2" cy="24.5" r="1.3" fill="#2a1f17"/>
      <circle cx="22.8" cy="24.5" r="1.3" fill="#2a1f17"/>
      <path d="M18.3 27.6q1.7 1.6 3.4 0" fill="none" stroke="#2a1f17" stroke-width="1.3" stroke-linecap="round"/>
    </svg>`;
  }
  if (mood === 'cold') {
    return `<svg viewBox="0 0 40 40" width="32" height="32" aria-hidden="true">
      <rect x="8" y="11" width="24" height="21" rx="8" fill="#89beef"/>
      <rect x="10.5" y="13.5" width="19" height="16" rx="6" fill="#c7e4fb"/>
      <path d="M14.5 22q1.8 1.4 3.6 0M21.9 22q1.8 1.4 3.6 0" fill="none" stroke="#1b2d42" stroke-width="1.5" stroke-linecap="round"/>
      <ellipse cx="20" cy="25.5" rx="1.8" ry="1.2" fill="#e8a454"/>
      <circle cx="10" cy="9" r="1.4" fill="#d9eeff"/>
      <circle cx="30" cy="8" r="1.8" fill="#d9eeff"/>
      <circle cx="27" cy="12" r="1" fill="#d9eeff"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 40 40" width="32" height="32" aria-hidden="true">
    <rect x="8" y="9" width="24" height="22" rx="7" fill="#d4af63"/>
    <text x="20" y="25" text-anchor="middle" font-size="16" font-weight="800" fill="#2a1f17">₹</text>
    <circle cx="29" cy="11" r="2.2" fill="#fff7e2"/>
  </svg>`;
}

function renderStreakWidget(todayISO, todayTotal) {
  if (!isStreakWidgetEnabled()) return '';
  const { streak, bestStreak, loggedToday, week } = computeExpenseStreak(state.expenses, todayISO);
  const first = getFirstName();
  const mood = streak === 0 ? 'fresh' : loggedToday ? 'hot' : 'cold';
  const moodCls = mood === 'cold' ? 'is-cold' : mood === 'fresh' ? 'is-fresh' : '';

  let msg = first ? `Start your streak, ${first}!` : 'Start your tracking streak!';
  let sub = 'Log 1 expense today to light it up';
  if (mood === 'hot') {
    msg = first ? `On fire, ${first}!` : 'Nice work, streak safe!';
    sub = `Today: ${fmtMoney(todayTotal)} · Keep it going`;
  } else if (mood === 'cold') {
    msg = first ? `Don't lose it, ${first}!` : 'Keep your streak alive!';
    sub = 'Log 1 expense before midnight';
  }

  const weekHtml = week
    .map(
      (d) => `
      <div class="streak-day ${d.done ? 'is-done' : ''} ${d.isToday ? 'is-today' : ''}" title="${escapeHtml(d.iso)}${d.done ? ' · Logged' : ''}">
        <span class="streak-dot">${d.done ? '✓' : ''}</span>
        <span class="streak-day-lbl">${escapeHtml(d.label)}</span>
      </div>`,
    )
    .join('');

  return `
    <div class="streak-widget ${moodCls}" role="region" aria-label="Daily expense streak widget">
      <button type="button" class="streak-dismiss-btn" data-action="hide-streak-widget" title="Hide widget on this device" aria-label="Hide streak widget">&times;</button>
      <div class="streak-widget-top">
        <div class="streak-mascot">${getStreakMascotSvg(mood)}</div>
        <div class="streak-widget-body">
          <div class="streak-count-row">
            <span class="streak-count">${streak}</span>
            <span class="streak-unit">day${streak === 1 ? '' : 's'} streak</span>
            ${bestStreak > streak ? `<span class="streak-best">Best: ${bestStreak}</span>` : ''}
          </div>
          <div class="streak-msg">${escapeHtml(msg)}</div>
          <div class="streak-sub">${escapeHtml(sub)}</div>
        </div>
      </div>
      <div class="streak-widget-bottom">
        <div class="streak-week">${weekHtml}</div>
        <button type="button" class="streak-log-btn" data-action="open-add">${loggedToday ? '+ Log More' : '+ Log Today'}</button>
      </div>
    </div>
  `;
}

function renderHome() {
  const container = $('#homeContent');
  const cur = state.settings.currency;
  const list = getMonthExpenses();
  const prevList = getPrevMonthExpenses();
  const total = sumAmounts(list);
  const prevTotal = sumAmounts(prevList);
  const monthLabel = formatMonthLabel(state.year, state.month);

  // Today total (only relevant if viewing current month)
  const liveNow = getNow();
  const todayISO = getTodayISO();
  const isCurrentMonth = state.year === liveNow.getFullYear() && state.month === liveNow.getMonth();
  const todayTotal = sumAmounts(state.expenses.filter((e) => e.date === todayISO));
  const daysInMonth = getDaysInMonth(state.year, state.month);

  // Average per day elapsed (or full month for past months)
  const daysElapsed = isCurrentMonth ? Math.max(1, liveNow.getDate()) : daysInMonth;
  const daysRemaining = isCurrentMonth ? Math.max(1, daysInMonth - liveNow.getDate() + 1) : 0;
  const avgPerDay = total / daysElapsed;

  // Highest spending day
  const dailySeries = buildDailySeries(list);
  const highestDay = dailySeries.reduce((best, d) => (d.total > best.total ? d : best), { day: 0, date: '', total: 0 });

  // Monthly budget calculations
  const budget = Number(state.settings.monthlyBudget) || 0;
  const hasBudget = budget > 0;
  const remaining = hasBudget ? budget - total : 0;
  const usedPct = hasBudget ? Math.min(100, Math.round((total / budget) * 100)) : 0;
  const isOver = hasBudget && total > budget;
  const safePerDay = hasBudget && remaining > 0 && daysRemaining > 0 ? remaining / daysRemaining : 0;

  // Friendly mood subtitle
  let moodLine = `Tracking every expense for ${monthLabel} — stay in control.`;
  if (hasBudget) {
    if (isOver) {
      moodLine = `You've gone ${fmtMoney(Math.abs(remaining))} over your ${monthLabel} limit — easy fix next week!`;
    } else if (usedPct >= 80) {
      moodLine = `Heads up — ${fmtMoney(remaining)} left in your pocket (${100 - usedPct}% remaining).`;
    } else {
      moodLine = `Nice pace! You still have ${fmtMoney(remaining)} left for ${monthLabel}.`;
    }
  } else if (total > 0) {
    moodLine = `Set a monthly limit to see exactly how much money you have left.`;
  }

  let heroInnerHtml = '';
  if (hasBudget) {
    const fillCls = isOver ? 'over' : usedPct >= 80 ? 'warn' : '';
    heroInnerHtml = `
      <div class="hero-top">
        <div>
          <div class="hero-label">${isOver ? `Over ${escapeHtml(monthLabel)} limit by` : `Left in your pocket (${escapeHtml(monthLabel)})`}</div>
          <div class="hero-amount">${escapeHtml(fmtMoney(Math.abs(remaining)))}</div>
        </div>
        <button type="button" class="hero-edit-btn" data-action="open-budget-modal">✎ Edit Limit</button>
      </div>

      <div class="hero-trio">
        <div class="hero-metric">
          <div class="hero-metric-label">Monthly Limit</div>
          <div class="hero-metric-val">${escapeHtml(fmtMoney(budget))}</div>
        </div>
        <div class="hero-metric">
          <div class="hero-metric-label">Spent So Far</div>
          <div class="hero-metric-val">${escapeHtml(fmtMoney(total))}</div>
        </div>
        <div class="hero-metric">
          <div class="hero-metric-label">${isOver ? 'Exceeded' : 'Remaining'}</div>
          <div class="hero-metric-val">${isOver ? '-' : ''}${escapeHtml(fmtMoney(Math.abs(remaining)))}</div>
        </div>
      </div>

      <div class="hero-budget">
        <div class="progress-track">
          <div class="progress-fill ${fillCls}" style="width:${usedPct}%"></div>
        </div>
        <div class="hero-safe-note">
          <span>${usedPct}% of monthly limit used</span>
          <span>${isCurrentMonth && !isOver ? `Safe to spend: ~${escapeHtml(fmtMoney(safePerDay))}/day (${daysRemaining}d left)` : prevTotal > 0 ? `${total <= prevTotal ? '↓' : '↑'} ${Math.round((Math.abs(total - prevTotal) / prevTotal) * 100)}% vs last month` : ''}</span>
        </div>
      </div>
    `;
  } else {
    let deltaText = 'Start fresh this month';
    if (prevTotal > 0) {
      const diff = total - prevTotal;
      const pct = Math.round((Math.abs(diff) / prevTotal) * 100);
      deltaText = diff <= 0 ? `↓ ${pct}% vs last month` : `↑ ${pct}% vs last month`;
    } else if (total > 0) {
      deltaText = `${list.length} expense${list.length === 1 ? '' : 's'} logged`;
    }

    heroInnerHtml = `
      <div class="hero-top">
        <div>
          <div class="hero-label">Total spent in ${escapeHtml(monthLabel)}</div>
          <div class="hero-amount">${escapeHtml(fmtMoney(total))}</div>
        </div>
        <button type="button" class="hero-edit-btn" data-action="open-budget-modal">+ Set Monthly Limit</button>
      </div>
      <div class="hero-trio">
        <div class="hero-metric">
          <div class="hero-metric-label">Monthly Limit</div>
          <div class="hero-metric-val">Not set</div>
        </div>
        <div class="hero-metric">
          <div class="hero-metric-label">Spent So Far</div>
          <div class="hero-metric-val">${escapeHtml(fmtMoney(total))}</div>
        </div>
        <div class="hero-metric">
          <div class="hero-metric-label">Remaining</div>
          <div class="hero-metric-val">—</div>
        </div>
      </div>
      <div class="hero-safe-note">
        <span>Tap <strong>+ Set Monthly Limit</strong> to track how much money is left.</span>
        <span>${escapeHtml(deltaText)}</span>
      </div>
    `;
  }

  const breakdown = buildCategoryBreakdown(list);
  const recentGroups = groupByDate(list).slice(0, 4);

  const greetPhoto = state.profile.photo || state.cloud.user?.photoURL || '';
  container.innerHTML = `
    <div class="stack">
      <div class="greeting-row">
        <div class="greeting-inner">
          ${greetPhoto ? `<img src="${escapeHtml(greetPhoto)}" alt="" class="greeting-avatar" width="42" height="42" referrerpolicy="no-referrer" />` : ''}
          <div>
            <h2 class="greeting-title">${escapeHtml(getGreeting())}</h2>
            <p class="greeting-sub">${escapeHtml(moodLine)}</p>
          </div>
        </div>
      </div>

      ${renderStreakWidget(todayISO, todayTotal)}

      <div class="hero-card ${isOver ? 'over-budget' : ''}">
        ${heroInnerHtml}
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">${isCurrentMonth ? "Today's Spend" : 'Active Days'}</div>
          <div class="stat-value">${isCurrentMonth ? escapeHtml(fmtMoney(todayTotal)) : dailySeries.filter((d) => d.total > 0).length}</div>
          <div class="stat-sub">${isCurrentMonth ? escapeHtml(formatDateHeading(todayISO).split('·')[1] || '') : `of ${dailySeries.length} days`}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Avg / Day</div>
          <div class="stat-value">${escapeHtml(fmtMoney(avgPerDay))}</div>
          <div class="stat-sub">Across ${daysElapsed} day${daysElapsed === 1 ? '' : 's'}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Highest Day</div>
          <div class="stat-value">${escapeHtml(fmtMoney(highestDay.total))}</div>
          <div class="stat-sub">${highestDay.total > 0 ? `${highestDay.day} ${monthLabel.split(' ')[0]}` : 'No spend yet'}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Transactions</div>
          <div class="stat-value">${list.length}</div>
          <div class="stat-sub">${breakdown.length} categor${breakdown.length === 1 ? 'y' : 'ies'}</div>
        </div>
      </div>

      ${renderLastMonthRecap(prevList, budget, cur)}

      ${list.length === 0 ? renderEmptyMonth() : `
        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Daily Spending</h3>
              <span class="bar-chart-tooltip" id="homeBarReadout">Tap a bar to filter</span>
            </div>
            ${renderDailyBarChart(dailySeries, cur, state.settings.hideAmounts)}
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Top Categories</h3>
              <button type="button" class="card-link" data-action="go-view" data-view="insights">See all</button>
            </div>
            ${renderCategoryBars(breakdown.slice(0, 5), total)}
          </div>
        </div>

        <div class="card" style="padding-bottom:14px">
          <div class="card-header">
            <h3 class="card-title">Recent Daily Log</h3>
            <button type="button" class="card-link" data-action="go-view" data-view="history">View all (${list.length})</button>
          </div>
          ${recentGroups
            .map(
              (g) => `
              <div class="day-group">
                <div class="day-header">
                  <span>${escapeHtml(formatDateHeading(g.date))}</span>
                  <span class="day-header-total">${escapeHtml(fmtMoney(g.total))}</span>
                </div>
                <div class="expense-list">
                  ${g.items.slice(0, 5).map(renderExpenseItem).join('')}
                </div>
              </div>`,
            )
            .join('')}
        </div>
      `}
    </div>
  `;
}

function getFilteredHistory() {
  let list = getMonthExpenses();
  const { query, category, payment, dayDate, sort } = state.filters;

  if (dayDate) {
    list = list.filter((e) => e.date === dayDate);
  }
  if (category !== 'all') {
    list = list.filter((e) => e.category === category);
  }
  if (payment !== 'all') {
    list = list.filter((e) => (e.payment || 'UPI') === payment);
  }
  if (query.trim()) {
    const q = query.trim().toLowerCase();
    const catMap = getCategoryMap();
    list = list.filter((e) => {
      const catName = catMap.get(e.category)?.name || '';
      return (
        (e.place || '').toLowerCase().includes(q) ||
        (e.note || '').toLowerCase().includes(q) ||
        catName.toLowerCase().includes(q) ||
        String(e.amount).includes(q)
      );
    });
  }

  if (sort === 'highest') {
    list = [...list].sort((a, b) => Number(b.amount) - Number(a.amount));
  } else if (sort === 'lowest') {
    list = [...list].sort((a, b) => Number(a.amount) - Number(b.amount));
  } else {
    list = [...list].sort((a, b) => b.date.localeCompare(a.date) || (getExpenseTime24(b) || '').localeCompare(getExpenseTime24(a) || '') || (b.createdAt || 0) - (a.createdAt || 0));
  }
  return list;
}

function renderHistory() {
  const container = $('#historyContent');
  const cur = state.settings.currency;
  const filtered = getFilteredHistory();
  const filteredTotal = sumAmounts(filtered);

  const catOptions = state.categories
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${state.filters.category === c.id ? 'selected' : ''}>${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</option>`,
    )
    .join('');

  const listHtml =
    filtered.length === 0
      ? `<div class="card empty-state">
          <div class="empty-icon">🔍</div>
          <h3>No matching expenses</h3>
          <p>${state.filters.query || state.filters.category !== 'all' || state.filters.payment !== 'all' || state.filters.dayDate ? 'Try clearing filters to see all expenses for this month.' : 'Add your first daily expense to start building your timeline.'}</p>
          <div class="empty-actions">
            ${state.filters.query || state.filters.category !== 'all' || state.filters.payment !== 'all' || state.filters.dayDate ? `<button type="button" class="btn btn-secondary" data-action="clear-filters">Clear Filters</button>` : ''}
            <button type="button" class="btn btn-primary" data-action="open-add">+ Add Expense</button>
          </div>
        </div>`
      : state.filters.sort === 'newest'
        ? renderDayGroups(filtered)
        : `<div class="expense-list">${filtered.map(renderExpenseItem).join('')}</div>`;

  container.innerHTML = `
    <div class="stack">
      <div class="filters-bar">
        <div class="search-box">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
          <input type="search" id="filterSearchInput" placeholder="Search place, note, category, or amount…" value="${escapeHtml(state.filters.query)}" />
        </div>
        <div class="filter-selects">
          <select id="filterCatSelect" aria-label="Filter by category">
            <option value="all" ${state.filters.category === 'all' ? 'selected' : ''}>All Categories</option>
            ${catOptions}
          </select>
          <select id="filterPaySelect" aria-label="Filter by payment mode">
            <option value="all" ${state.filters.payment === 'all' ? 'selected' : ''}>All Modes</option>
            ${['UPI', 'Cash', 'Card', 'Bank', 'Wallet'].map((m) => `<option value="${m}" ${state.filters.payment === m ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
          <select id="filterSortSelect" aria-label="Sort expenses">
            <option value="newest" ${state.filters.sort === 'newest' ? 'selected' : ''}>By Date</option>
            <option value="highest" ${state.filters.sort === 'highest' ? 'selected' : ''}>Highest First</option>
            <option value="lowest" ${state.filters.sort === 'lowest' ? 'selected' : ''}>Lowest First</option>
          </select>
        </div>
      </div>

      <div class="filter-summary">
        <span>
          Showing <strong>${filtered.length}</strong> expense${filtered.length === 1 ? '' : 's'} · Total: <strong>${escapeHtml(fmtMoney(filteredTotal))}</strong>
          ${state.filters.dayDate ? `<button type="button" class="pill-tag" style="margin-left:6px;border:none;cursor:pointer" data-action="clear-day-filter">${escapeHtml(state.filters.dayDate)} &times;</button>` : ''}
        </span>
        <button type="button" class="card-link" data-action="export-month-csv">Export CSV</button>
      </div>

      ${listHtml}
    </div>
  `;

  // Re-attach input listeners
  const searchEl = $('#filterSearchInput');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      state.filters.query = e.target.value;
      const pos = e.target.selectionStart;
      renderHistory();
      const ref = $('#filterSearchInput');
      if (ref) {
        ref.focus();
        ref.setSelectionRange(pos, pos);
      }
    });
  }
  $('#filterCatSelect')?.addEventListener('change', (e) => {
    state.filters.category = e.target.value;
    renderHistory();
  });
  $('#filterPaySelect')?.addEventListener('change', (e) => {
    state.filters.payment = e.target.value;
    renderHistory();
  });
  $('#filterSortSelect')?.addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    renderHistory();
  });
}

function renderInsights() {
  const container = $('#insightsContent');
  const cur = state.settings.currency;
  const list = getMonthExpenses();
  const prevList = getPrevMonthExpenses();
  const total = sumAmounts(list);
  const prevTotal = sumAmounts(prevList);
  const monthLabel = formatMonthLabel(state.year, state.month);

  const hasAnyExpenses = state.expenses.length > 0;
  if (!hasAnyExpenses) {
    container.innerHTML = renderEmptyMonth();
    return;
  }

  const breakdown = buildCategoryBreakdown(list);
  const dailySeries = buildDailySeries(list);
  const monthlySeries = buildMonthlySeries(12);
  const barSeries = state.charts.barMode === 'monthly' ? monthlySeries : dailySeries;
  const lineSeries = state.charts.lineMode === 'monthly' ? monthlySeries : dailySeries;
  const topPlaces = buildTopPlaces(list);
  const diff = total - prevTotal;

  const payMap = new Map();
  for (const e of list) {
    const mode = e.payment || 'UPI';
    payMap.set(mode, (payMap.get(mode) || 0) + (Number(e.amount) || 0));
  }
  const payList = [...payMap.entries()].sort((a, b) => b[1] - a[1]);

  container.innerHTML = `
    <div class="stack">
      <!-- 1. Category Pie Chart + Month-over-Month -->
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Category Pie Chart (${escapeHtml(monthLabel)})</h3>
          </div>
          ${renderPieChart(breakdown, total, cur, state.settings.hideAmounts)}
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Month-over-Month</h3>
          </div>
          <div class="stack" style="gap:10px">
            <div class="stat-card" style="background:var(--bg)">
              <div class="stat-label">This Month (${escapeHtml(monthLabel)})</div>
              <div class="stat-value">${escapeHtml(fmtMoney(total))}</div>
              <div class="stat-sub">${list.length} entries logged</div>
            </div>
            <div class="stat-card" style="background:var(--bg)">
              <div class="stat-label">Previous Month</div>
              <div class="stat-value">${escapeHtml(fmtMoney(prevTotal))}</div>
              <div class="stat-sub">${prevList.length} entries logged</div>
            </div>
            <div class="stat-card" style="background:${diff <= 0 ? 'var(--success-soft)' : 'var(--danger-soft)'};border-color:transparent">
              <div class="stat-label">Difference</div>
              <div class="stat-value" style="color:${diff <= 0 ? 'var(--success)' : 'var(--danger)'}">
                ${prevTotal === 0 ? 'No prior data' : `${diff <= 0 ? 'Saved ' : 'More by '}${escapeHtml(fmtMoney(Math.abs(diff)))}`}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. Independent Bar Chart (Daily / Monthly) -->
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap">
          <div>
            <h3 class="card-title">Bar Chart — ${state.charts.barMode === 'monthly' ? 'Last 12 Months' : escapeHtml(monthLabel)}</h3>
          </div>
          <div class="chart-controls">
            <span class="bar-chart-tooltip" id="barChartReadout">Tap any bar</span>
            <div class="seg-toggle" role="group" aria-label="Bar chart range">
              <button type="button" class="seg-btn ${state.charts.barMode === 'daily' ? 'active' : ''}" data-chart-bar="daily">Daily</button>
              <button type="button" class="seg-btn ${state.charts.barMode === 'monthly' ? 'active' : ''}" data-chart-bar="monthly">Monthly</button>
            </div>
          </div>
        </div>
        ${renderDailyBarChart(barSeries, cur, state.settings.hideAmounts, state.charts.barMode)}
      </div>

      <!-- 3. Independent Line Chart (Daily / Monthly) -->
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap">
          <div>
            <h3 class="card-title">Line Chart — ${state.charts.lineMode === 'monthly' ? 'Last 12 Months' : escapeHtml(monthLabel)}</h3>
          </div>
          <div class="chart-controls">
            <span class="bar-chart-tooltip" id="lineChartReadout">Tap any point</span>
            <div class="seg-toggle" role="group" aria-label="Line chart range">
              <button type="button" class="seg-btn ${state.charts.lineMode === 'daily' ? 'active' : ''}" data-chart-line="daily">Daily</button>
              <button type="button" class="seg-btn ${state.charts.lineMode === 'monthly' ? 'active' : ''}" data-chart-line="monthly">Monthly</button>
            </div>
          </div>
        </div>
        ${renderLineChart(lineSeries, cur, state.settings.hideAmounts, state.charts.lineMode)}
      </div>

      <!-- Category Bars, Top Places & Payment Modes -->
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Category Breakdown</h3>
          </div>
          ${breakdown.length ? renderCategoryBars(breakdown, total) : '<p class="muted" style="margin:0;font-size:0.86rem">No expenses in this month yet.</p>'}
        </div>

        <div class="stack">
          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Top Places (Where you spent most)</h3>
            </div>
            ${topPlaces.length
              ? topPlaces
                  .map(
                    (p, i) => `
                  <div class="place-row">
                    <div class="place-rank">${i + 1}</div>
                    <div class="place-info">
                      <div class="place-name">${escapeHtml(p.name)}</div>
                      <div class="place-count">${p.count} visit${p.count === 1 ? '' : 's'}</div>
                    </div>
                    <div class="place-total">${escapeHtml(fmtMoney(p.total))}</div>
                  </div>`,
                  )
                  .join('')
              : '<p class="muted" style="margin:0;font-size:0.86rem">No expenses in this month yet.</p>'}
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Payment Modes</h3>
            </div>
            ${payList.length
              ? payList
                  .map(([mode, amt]) => {
                    const pct = total > 0 ? Math.round((amt / total) * 100) : 0;
                    return `
                      <div class="cat-row">
                        <div class="cat-row-top">
                          <span class="cat-row-name">${escapeHtml(mode)}</span>
                          <span class="cat-row-right">${escapeHtml(fmtMoney(amt))}<span>${pct}%</span></span>
                        </div>
                        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(pct, 2)}%;background:var(--primary)"></div></div>
                      </div>`;
                  })
                  .join('')
              : '<p class="muted" style="margin:0;font-size:0.86rem">No expenses in this month yet.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderPersonalDetailsCard() {
  const p = state.profile;
  const fallbackInitial = (p.name || state.cloud.user?.displayName || p.email || 'U').charAt(0).toUpperCase();
  return `
    <div class="card" id="personalDetailsCard">
      <div class="card-header">
        <h3 class="card-title">Personal Details <span class="muted" style="font-size:0.8rem">(optional)</span></h3>
      </div>
      <form id="profileForm" autocomplete="off">
        <input type="file" id="profilePhotoInput" accept="image/png,image/jpeg,image/webp,image/*" class="hidden" />
        <div class="profile-photo-row">
          <div class="profile-avatar-lg">
            ${p.photo ? `<img src="${escapeHtml(p.photo)}" alt="Profile photo" />` : escapeHtml(fallbackInitial)}
          </div>
          <div class="profile-photo-actions">
            <div class="profile-photo-btns">
              <button type="button" class="btn btn-secondary btn-sm" data-action="pick-profile-photo">${p.photo ? 'Change Photo' : 'Upload Photo'}</button>
              ${p.photo ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-action="remove-profile-photo">Remove</button>` : ''}
            </div>
            <span class="muted" style="font-size:0.76rem">Optional · Saved privately on this device.</span>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label for="profName">Full Name</label>
            <input type="text" id="profName" maxlength="40" placeholder="Optional" value="${escapeHtml(p.name)}" />
          </div>
          <div class="form-group">
            <label for="profAge">Age</label>
            <input type="number" id="profAge" min="1" max="120" placeholder="Optional" value="${escapeHtml(p.age)}" />
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label for="profEmail">Email</label>
            <input type="email" id="profEmail" maxlength="120" placeholder="Optional" value="${escapeHtml(p.email)}" />
          </div>
          <div class="form-group">
            <label for="profPhone">Phone</label>
            <input type="tel" id="profPhone" maxlength="20" placeholder="Optional" value="${escapeHtml(p.phone)}" />
          </div>
        </div>

        <div style="display:flex;justify-content:flex-end">
          <button type="submit" class="btn btn-primary btn-sm">Save Details</button>
        </div>
      </form>
    </div>
  `;
}

async function compressProfilePhoto(file) {
  const allowed = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
  if (!allowed.has((file.type || '').toLowerCase()) && !/\.(png|jpe?g|webp)$/i.test(file.name || '')) {
    throw new Error('Please choose a PNG, JPG, or WEBP image.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Image is too large (max 10 MB).');
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not read image.'));
      i.src = url;
    });
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2;
    const sy = (img.height - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderSettings() {
  const container = $('#settingsContent');
  const kbUsed = state.storage.usage ? (state.storage.usage / 1024).toFixed(1) : '—';
  const lastBackup = state.settings.lastBackupAt
    ? new Date(state.settings.lastBackupAt).toLocaleString('en-IN')
    : 'Never backed up yet';

  const curOptions = CURRENCIES.map(
    (c) => `<option value="${escapeHtml(c.symbol)}" ${state.settings.currency === c.symbol ? 'selected' : ''}>${escapeHtml(c.label)}</option>`,
  ).join('');

  const defaultIds = new Set(DEFAULT_CATEGORIES.map((c) => c.id));
  const catChips = state.categories
    .map((c) => {
      const canDelete = !defaultIds.has(c.id);
      return `
        <span class="cat-manage-chip">
          <span>${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</span>
          ${canDelete ? `<button type="button" class="cat-del-btn" data-del-cat="${escapeHtml(c.id)}" title="Delete category">&times;</button>` : ''}
        </span>`;
    })
    .join('');

  container.innerHTML = `
    <div class="stack">
      ${renderCloudCard()}

      ${renderPersonalDetailsCard()}

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Preferences</h3>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <strong>Monthly Budget Limit</strong>
            <span>Get a live progress bar on the dashboard (set 0 to hide).</span>
          </div>
          <div class="setting-control">
            <input type="number" id="settingBudget" min="0" step="100" value="${Number(state.settings.monthlyBudget) || 0}" />
            <button type="button" class="btn btn-primary btn-sm" data-action="save-budget">Save</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <strong>Currency Symbol</strong>
            <span>Used across all totals, charts, and exports.</span>
          </div>
          <div class="setting-control">
            <select id="settingCurrency">${curOptions}</select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <strong>Appearance</strong>
            <span>Switch between crisp Light and calm Dark theme.</span>
          </div>
          <div class="setting-control">
            <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-theme">
              ${state.settings.theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}
            </button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <strong>Streak Mini-Widget</strong>
            <span>Show a daily streak card on Overview (this device only).</span>
          </div>
          <div class="setting-control">
            <button type="button" class="btn ${isStreakWidgetEnabled() ? 'btn-secondary' : 'btn-primary'} btn-sm" data-action="toggle-streak-widget">
              ${isStreakWidgetEnabled() ? 'Hide Widget' : 'Turn On'}
            </button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Categories</h3>
          <button type="button" class="btn btn-secondary btn-sm" data-action="open-cat-modal">+ New Category</button>
        </div>
        <div class="cat-chips-manage">${catChips}</div>
      </div>

      ${renderPermissionsCard()}

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Backup &amp; Export</h3>
        </div>
        <div class="backup-buttons">
          <button type="button" class="btn btn-primary btn-sm" data-action="export-json">Download Full Backup (JSON)</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="import-json">Restore Backup (JSON)</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="export-all-csv">Export All (CSV / Excel)</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header" style="margin-bottom:0">
          <h3 class="card-title">Install on Phone &amp; Laptop (Chrome)</h3>
          <button type="button" class="btn btn-primary btn-sm" data-action="install-app">Install Now</button>
        </div>
      </div>

      <div class="card danger-card">
        <div class="card-header">
          <h3 class="card-title" style="color:var(--danger)">Danger Zone</h3>
        </div>
        <div class="setting-row" style="border:none;padding:0">
          <div class="setting-info">
            <strong>Delete All Expenses</strong>
            <span>Permanently removes every saved expense on this device. This cannot be undone unless you have a backup.</span>
          </div>
          <div class="setting-control">
            <button type="button" class="btn btn-danger-ghost btn-sm" data-action="wipe-all">Delete All Data</button>
          </div>
        </div>
      </div>
    </div>
  `;

  $('#settingCurrency')?.addEventListener('change', async (e) => {
    state.settings.currency = e.target.value;
    await saveSettings(state.settings);
    mirrorToFallback(state);
    pushSettings(state.settings).catch(() => {});
    render();
    showToast(`Currency set to ${e.target.value}`);
  });

  $('#profileForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ageRaw = String($('#profAge')?.value ?? '').trim();
    let age = '';
    if (ageRaw) {
      const ageNum = Number(ageRaw);
      if (!Number.isFinite(ageNum) || ageNum < 1 || ageNum > 120) {
        showToast('Please enter a valid age (1–120) or leave it blank.');
        return;
      }
      age = String(Math.round(ageNum));
    }
    state.profile = await saveProfile({
      ...state.profile,
      name: sanitizeString($('#profName')?.value, 40),
      email: sanitizeString($('#profEmail')?.value, 120),
      phone: sanitizeString($('#profPhone')?.value, 20),
      age,
    });
    updateSidebarAccount();
    showToast('Personal details saved');
  });

  $('#profilePhotoInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressProfilePhoto(file);
      state.profile = await saveProfile({ ...state.profile, photo: dataUrl });
      updateSidebarAccount();
      renderSettings();
      showToast('Profile photo updated');
    } catch (err) {
      showToast(sanitizeString(err?.message || 'Could not update photo.', 80));
    }
  });
}

function render() {
  // Header & live month calendar picker
  $('#pageTitle').textContent = VIEW_TITLES[state.view] || 'Pocketry';
  const monthTextEl = $('#monthLabelText');
  if (monthTextEl) monthTextEl.textContent = formatMonthLabel(state.year, state.month);
  const monthInput = $('#monthCalendarInput');
  if (monthInput) monthInput.value = getMonthKey(state.year, state.month);

  // Active nav highlighting
  document.querySelectorAll('[data-view]').forEach((btn) => {
    const isNav = btn.classList.contains('nav-item') || btn.classList.contains('bnav-item');
    if (isNav) btn.classList.toggle('active', btn.dataset.view === state.view);
  });

  // Active view section
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${state.view}`)?.classList.add('active');

  if (state.view === 'home') renderHome();
  else if (state.view === 'history') renderHistory();
  else if (state.view === 'insights') renderInsights();
  else if (state.view === 'settings') renderSettings();

  updateStorageBadge();
}

function switchView(view) {
  if (!VIEW_TITLES[view]) return;
  state.view = view;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function changeMonth(delta) {
  const d = new Date(state.year, state.month + delta, 1);
  state.year = d.getFullYear();
  state.month = d.getMonth();
  state.filters.dayDate = '';
  render();
}

// ---------- Add / Edit Expense Modal ----------
function buildPlaceSuggestions() {
  const dl = $('#placeSuggestions');
  if (!dl) return;
  const seen = new Set();
  const recent = [];
  for (const e of [...state.expenses].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))) {
    const p = (e.place || '').trim();
    if (!p || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    recent.push(p);
    if (recent.length >= 25) break;
  }
  dl.innerHTML = recent.map((p) => `<option value="${escapeHtml(p)}"></option>`).join('');
}

function renderCategoryPicker(selectedId) {
  const picker = $('#categoryPicker');
  const hidden = $('#expCategory');
  if (!picker || !hidden) return;
  const chosen = selectedId || state.categories[0]?.id || 'other';
  hidden.value = chosen;
  picker.innerHTML = state.categories
    .map(
      (c) => `
      <button type="button" class="cat-option ${c.id === chosen ? 'selected' : ''}" data-pick-cat="${escapeHtml(c.id)}" role="radio" aria-checked="${c.id === chosen}">
        <span class="cat-em">${escapeHtml(c.emoji)}</span>
        <span>${escapeHtml(c.name)}</span>
      </button>`,
    )
    .join('');
}

let activePreviewUrl = '';
let lastOriginalReceiptFile = null;
let activeCameraStream = null;
let cameraFacingMode = 'environment';

function stopCameraStream() {
  if (activeCameraStream) {
    activeCameraStream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // Ignore
      }
    });
    activeCameraStream = null;
  }
  const video = $('#cameraVideo');
  if (video) video.srcObject = null;
}

function closeCameraModal() {
  stopCameraStream();
  $('#cameraModal')?.classList.add('hidden');
}

async function startCameraStream(facing = 'environment') {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new Error('Live camera is not supported in this browser or requires HTTPS / localhost.');
  }
  stopCameraStream();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing } },
      audio: false,
    });
  } catch (err) {
    // Retry with any available camera if specific facingMode is unavailable on laptop
    if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError') {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } else {
      throw err;
    }
  }
  activeCameraStream = stream;
  const video = $('#cameraVideo');
  if (video) {
    video.srcObject = stream;
    await video.play().catch(() => {});
  }
}

let permResolver = null;
let permModalMode = 'request';
const PERM_ICON_SVG = {
  camera:
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
  gallery:
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
};

function getPermKey(kind) {
  return `pocketry_perm_${kind}`;
}

function getPermissionState(kind) {
  try {
    const saved = localStorage.getItem(getPermKey(kind));
    if (saved === 'always' || saved === 'deny') return saved;
    if (sessionStorage.getItem(getPermKey(kind)) === 'session') return 'session';
  } catch {
    // Ignore storage errors
  }
  return 'ask';
}

function setPermissionState(kind, mode) {
  try {
    if (mode === 'always' || mode === 'deny') {
      localStorage.setItem(getPermKey(kind), mode);
      sessionStorage.removeItem(getPermKey(kind));
    } else if (mode === 'session') {
      localStorage.removeItem(getPermKey(kind));
      sessionStorage.setItem(getPermKey(kind), 'session');
    } else {
      localStorage.removeItem(getPermKey(kind));
      sessionStorage.removeItem(getPermKey(kind));
    }
  } catch {
    // Ignore storage errors
  }
}

function formatPermLabel(mode) {
  if (mode === 'always') return 'Always Allowed';
  if (mode === 'session') return 'While Using App';
  if (mode === 'deny') return 'Denied';
  return 'Ask Every Time';
}

function closePermissionModal(choice = 'cancel') {
  $('#permissionModal')?.classList.add('hidden');
  const resolvedChoice = choice === 'cancel' ? (permModalMode === 'manage' ? null : 'deny') : choice;
  permModalMode = 'request';
  if (permResolver) {
    const resolve = permResolver;
    permResolver = null;
    resolve(resolvedChoice);
  }
}

async function requestAppPermission(kind) {
  const existing = getPermissionState(kind);
  if (existing === 'always' || existing === 'session') return true;
  if (existing === 'deny') {
    showToast(`${kind === 'camera' ? 'Camera' : 'Gallery'} is denied — update it in Settings → App Permissions.`);
    return false;
  }

  const isCam = kind === 'camera';
  permModalMode = 'request';
  $('#permOnceBtn')?.classList.remove('hidden');
  $('#permAskBtn')?.classList.add('hidden');
  const choice = await new Promise((resolve) => {
    permResolver = resolve;
    $('#permModalIcon').innerHTML = PERM_ICON_SVG[isCam ? 'camera' : 'gallery'];
    $('#permModalTitle').textContent = isCam ? 'Allow Camera Access?' : 'Allow Gallery / Files Access?';
    $('#permModalMessage').textContent = isCam
      ? 'Pocketry wants to use your camera only to snap a payment receipt photo. Camera turns off right after capture and photos never leave this device.'
      : 'Pocketry wants to open your gallery or files to select a payment screenshot or receipt. Images are read privately on this device and never uploaded.';
    $('#permissionModal')?.classList.remove('hidden');
  });

  if (choice === 'always' || choice === 'session') {
    setPermissionState(kind, choice);
    if (state.view === 'settings') renderSettings();
    return true;
  }
  if (choice === 'once') {
    return true;
  }
  return false;
}

async function openPermissionSettingsModal(kind) {
  const isCam = kind === 'camera';
  permModalMode = 'manage';
  $('#permOnceBtn')?.classList.add('hidden');
  $('#permAskBtn')?.classList.remove('hidden');
  const choice = await new Promise((resolve) => {
    permResolver = resolve;
    $('#permModalIcon').innerHTML = PERM_ICON_SVG[isCam ? 'camera' : 'gallery'];
    $('#permModalTitle').textContent = isCam ? 'Camera Permission' : 'Gallery / Files Permission';
    $('#permModalMessage').textContent = isCam
      ? 'Choose how Pocketry should access your camera for receipt photo scanning.'
      : 'Choose how Pocketry should access your gallery or files for screenshot scanning.';
    $('#permissionModal')?.classList.remove('hidden');
  });

  if (!choice) return;
  setPermissionState(kind, choice);
  renderSettings();
  showToast(`${isCam ? 'Camera' : 'Gallery'} permission: ${formatPermLabel(choice)}`);
}

function renderPermissionsCard() {
  const camState = getPermissionState('camera');
  const galState = getPermissionState('gallery');
  const camBtnCls = camState === 'ask' || camState === 'deny' ? 'btn-primary' : 'btn-secondary';
  const camBtnTxt = camState === 'ask' || camState === 'deny' ? 'Give Permission' : 'Change';
  const galBtnCls = galState === 'ask' || galState === 'deny' ? 'btn-primary' : 'btn-secondary';
  const galBtnTxt = galState === 'ask' || galState === 'deny' ? 'Give Permission' : 'Change';
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">App Permissions</h3>
      </div>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Camera (Live Photo Scan)</strong>
          <span>Current: ${escapeHtml(formatPermLabel(camState))}</span>
        </div>
        <div class="setting-control">
          <button type="button" class="btn ${camBtnCls} btn-sm" data-manage-perm="camera">${camBtnTxt}</button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Gallery / Files (Screenshot Scan)</strong>
          <span>Current: ${escapeHtml(formatPermLabel(galState))}</span>
        </div>
        <div class="setting-control">
          <button type="button" class="btn ${galBtnCls} btn-sm" data-manage-perm="gallery">${galBtnTxt}</button>
        </div>
      </div>
    </div>
  `;
}

async function openCameraWithPermission() {
  // 1. Explicit 4-option in-app permission gate (Always / While Using App / Once / Deny)
  const allowed = await requestAppPermission('camera');
  if (!allowed) {
    showToast('Camera permission denied — camera was not opened.');
    return;
  }

  // 2. Request native browser camera permission via getUserMedia
  try {
    cameraFacingMode = 'environment';
    await startCameraStream(cameraFacingMode);
    $('#cameraModal')?.classList.remove('hidden');
  } catch (err) {
    stopCameraStream();
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      showToast('Camera blocked by browser. Allow Camera in site settings to take photos.');
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      showToast('No camera detected on this device.');
    } else {
      showToast(sanitizeString(err?.message || 'Could not open camera.', 80));
    }
  }
}

async function captureCameraPhoto() {
  const video = $('#cameraVideo');
  if (!video || !activeCameraStream || !video.videoWidth) {
    showToast('Camera is still loading — please try again.');
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Stop camera immediately after snap so LED turns off right away
  closeCameraModal();

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  if (!blob) {
    showToast('Could not capture photo — please try again.');
    return;
  }
  const file = new File([blob], `receipt-${Date.now()}.jpg`, { type: 'image/jpeg' });
  await handleReceiptScan(file);
}

async function openGalleryWithPermission() {
  const allowed = await requestAppPermission('gallery');
  if (!allowed) {
    showToast('Gallery access denied — no files were opened.');
    return;
  }
  const input = $('#receiptFileInput');
  if (input) {
    input.value = '';
    input.click();
  }
}

function clearScanPreview() {
  if (activePreviewUrl) {
    URL.revokeObjectURL(activePreviewUrl);
    activePreviewUrl = '';
  }
  const wrap = $('#scanStatusWrap');
  const img = $('#scanPreviewImg');
  const label = $('#scanStatusLabel');
  const bar = $('#scanBarFill');
  const input = $('#receiptFileInput');
  const camInput = $('#cameraFileInput');
  if (wrap) wrap.classList.add('hidden');
  if (img) img.removeAttribute('src');
  if (label) {
    label.textContent = '';
    label.className = 'scan-label';
  }
  if (bar) bar.style.width = '0%';
  if (input) input.value = '';
  if (camInput) camInput.value = '';
}

function openOcrReviewModal(parsed, previewUrl, detectedFields) {
  const modal = $('#ocrReviewModal');
  if (!modal) return;

  const thumb = $('#ocrReviewThumb');
  if (thumb) {
    if (previewUrl) {
      thumb.src = previewUrl;
      thumb.classList.remove('hidden');
    } else {
      thumb.removeAttribute('src');
      thumb.classList.add('hidden');
    }
  }

  const catSel = $('#revCategory');
  if (catSel) {
    catSel.innerHTML = state.categories
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</option>`)
      .join('');
    catSel.value = parsed.category && state.categories.some((c) => c.id === parsed.category)
      ? parsed.category
      : (state.categories[0]?.id || 'other');
  }

  const amtEl = $('#revAmount');
  const placeEl = $('#revPlace');
  const dateEl = $('#revDate');
  const timeEl = $('#revTime');
  const payEl = $('#revPayment');
  const noteEl = $('#revNote');

  amtEl.value = parsed.amount !== null ? parsed.amount : '';
  placeEl.value = parsed.place || '';
  dateEl.value = parsed.date || getTodayISO();
  if (timeEl) timeEl.value = sanitizeTime(parsed.time);
  payEl.value = parsed.payment || 'UPI';
  noteEl.value = '';

  amtEl.classList.toggle('field-missing', parsed.amount === null);
  placeEl.classList.toggle('field-missing', !parsed.place);
  timeEl?.classList.toggle('field-missing', !parsed.time);

  const missing = [];
  if (parsed.amount === null) missing.push('Amount');
  if (!parsed.place) missing.push('Place');
  if (!parsed.time) missing.push('Time');

  const headline = $('#ocrReviewHeadline');
  const summary = $('#ocrReviewSummary');
  if (missing.length > 0) {
    const missingText = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} & ${missing[missing.length - 1]}`;
    if (headline) headline.textContent = `Please add missing: ${missingText}`;
    if (summary) summary.textContent = detectedFields.length
      ? `Fetched: ${detectedFields.join(', ')}. Edit anything below, then Confirm & Save.`
      : 'Could not read all details clearly — fill them in below before saving.';
  } else {
    if (headline) headline.textContent = 'Review scanned details before saving';
    if (summary) summary.textContent = `Fetched: ${detectedFields.join(', ')}. Edit anything if needed, then tap Confirm & Save.`;
  }

  modal.classList.remove('hidden');
  setTimeout(() => {
    if (parsed.amount === null) amtEl.focus();
    else if (!parsed.place) placeEl.focus();
  }, 50);
}

function closeOcrReviewModal() {
  $('#ocrReviewModal')?.classList.add('hidden');
  $('#revAmount')?.classList.remove('field-missing');
  $('#revPlace')?.classList.remove('field-missing');
  $('#revTime')?.classList.remove('field-missing');
}

function applyOcrReviewToMainForm() {
  if ($('#revAmount').value) $('#expAmount').value = $('#revAmount').value;
  if ($('#revPlace').value.trim()) $('#expPlace').value = $('#revPlace').value.trim();
  if ($('#revDate').value) $('#expDate').value = $('#revDate').value;
  if ($('#expTime')) $('#expTime').value = sanitizeTime($('#revTime')?.value);
  if ($('#revPayment').value) $('#expPayment').value = $('#revPayment').value;
  if ($('#revCategory').value) renderCategoryPicker($('#revCategory').value);
  $('#expNote').value = $('#revNote').value.trim();
  closeOcrReviewModal();
  showToast('Details copied — tap Save Expense when ready');
}

async function handleOcrReviewSubmit(e) {
  e.preventDefault();
  const amount = sanitizeAmount($('#revAmount').value);
  const place = sanitizeString($('#revPlace').value, 80);
  const category = sanitizeString($('#revCategory').value, 80) || 'other';
  const date = sanitizeDate($('#revDate').value);
  const time = sanitizeTime($('#revTime')?.value);
  const payment = sanitizePayment($('#revPayment').value);
  const note = sanitizeString($('#revNote').value, 160);

  if (amount === null || !place || !date) {
    showToast('Please enter a valid Amount, Place, and Date.');
    if (amount === null) $('#revAmount').classList.add('field-missing');
    if (!place) $('#revPlace').classList.add('field-missing');
    return;
  }

  const ts = Date.now();
  const createdAt = time ? buildTimestampFromDateTime(date, time, ts) : ts;
  const exp = { id: uid(), amount, place, category, date, time, payment, note, createdAt, updatedAt: ts };
  state.expenses.push(exp);

  const [y, m] = date.split('-').map(Number);
  if (y && m) {
    state.year = y;
    state.month = m - 1;
  }

  // Update UI immediately (zero perceived buffer); persist locally & to cloud in background
  closeOcrReviewModal();
  closeExpenseModal();
  render();
  showToast(`Saved ${formatMoney(amount, state.settings.currency)} at ${place}`);

  saveExpense(exp)
    .then(() => refreshStorageEstimate())
    .catch(() => {});
  setTimeout(() => mirrorToFallback(state), 0);
  pushExpense(exp).catch(() => {});
}

async function handleReceiptScan(file, { skipEditor = false } = {}) {
  if (!file) return;
  if (!skipEditor) {
    lastOriginalReceiptFile = file;
    let editedFile = file;
    try {
      editedFile = await openImageEditor(file);
    } catch {
      editedFile = file;
    }
    if (!editedFile) {
      // User cancelled editor before scanning
      if ($('#receiptFileInput')) $('#receiptFileInput').value = '';
      if ($('#cameraFileInput')) $('#cameraFileInput').value = '';
      return;
    }
    file = editedFile;
  }
  clearScanPreview();
  const wrap = $('#scanStatusWrap');
  const img = $('#scanPreviewImg');
  const label = $('#scanStatusLabel');
  const bar = $('#scanBarFill');
  if (!wrap || !label || !bar) return;

  activePreviewUrl = URL.createObjectURL(file);
  if (img) img.src = activePreviewUrl;
  wrap.classList.remove('hidden');
  label.className = 'scan-label';
  label.textContent = 'Starting scanner…';
  bar.style.width = '8%';

  try {
    const parsed = await scanPaymentScreenshot(file, state.categories, ({ label: msg, pct }) => {
      label.textContent = msg;
      bar.style.width = `${Math.min(100, Math.max(5, pct))}%`;
    });

    const filled = [];
    if (parsed.amount !== null) {
      $('#expAmount').value = parsed.amount;
      filled.push('Amount');
    }
    if (parsed.place) {
      $('#expPlace').value = parsed.place;
      filled.push('Place');
    }
    if (parsed.date) {
      $('#expDate').value = parsed.date;
      filled.push('Date');
    }
    if ($('#expTime')) {
      $('#expTime').value = sanitizeTime(parsed.time);
      if (parsed.time) filled.push('Time');
    }
    if (parsed.payment) {
      $('#expPayment').value = parsed.payment;
    }
    if (parsed.category) {
      renderCategoryPicker(parsed.category);
      filled.push('Category');
    }

    bar.style.width = '100%';
    if (filled.length > 0 && parsed.amount !== null) {
      label.className = 'scan-label ok';
      label.textContent = `Auto-filled: ${filled.join(', ')} — please confirm!`;
    } else if (filled.length > 0) {
      label.className = 'scan-label';
      label.textContent = `Found ${filled.join(', ')} — review & add missing details.`;
    } else {
      label.className = 'scan-label err';
      label.textContent = 'Could not read details — fill manually in confirmation box.';
    }

    // Open dedicated editable Confirmation screen showing every fetched detail before saving
    openOcrReviewModal(parsed, activePreviewUrl, filled);
  } catch (err) {
    bar.style.width = '0%';
    label.className = 'scan-label err';
    label.textContent = sanitizeString(err?.message || 'Scan failed. Try again.', 80);
  }
}

function openExpenseModal(editId = null) {
  const modal = $('#expenseModal');
  const form = $('#expenseForm');
  form.reset();
  clearScanPreview();
  $('#modalCurrency').textContent = state.settings.currency;
  buildPlaceSuggestions();

  if (editId) {
    const exp = state.expenses.find((e) => e.id === editId);
    if (!exp) return;
    $('#expenseModalTitle').textContent = 'Edit Expense';
    $('#saveExpenseBtn').textContent = 'Update Expense';
    $('#expId').value = exp.id;
    $('#expAmount').value = exp.amount;
    $('#expPlace').value = exp.place;
    $('#expDate').value = exp.date;
    if ($('#expTime')) $('#expTime').value = getExpenseTime24(exp) || getCurrentTime24();
    $('#expPayment').value = exp.payment || 'UPI';
    $('#expNote').value = exp.note || '';
    $('#deleteExpenseBtn').classList.remove('hidden');
    renderCategoryPicker(exp.category);
  } else {
    $('#expenseModalTitle').textContent = 'Add Expense';
    $('#saveExpenseBtn').textContent = 'Save Expense';
    $('#expId').value = '';
    const liveNow = getNow();
    const isCurrentMonth = state.year === liveNow.getFullYear() && state.month === liveNow.getMonth();
    $('#expDate').value = isCurrentMonth ? getTodayISO() : `${state.year}-${pad2(state.month + 1)}-01`;
    if ($('#expTime')) $('#expTime').value = getCurrentTime24();
    $('#expPayment').value = 'UPI';
    $('#deleteExpenseBtn').classList.add('hidden');
    renderCategoryPicker(state.categories[0]?.id);
  }

  modal.classList.remove('hidden');
  // Always scroll modal form to the very top so the Scan/Upload/Camera box is immediately visible
  form.scrollTop = 0;
  setTimeout(() => {
    form.scrollTop = 0;
    try {
      $('#expAmount')?.focus({ preventScroll: true });
    } catch {
      // Ignore on older browsers
    }
  }, 60);
}

function closeExpenseModal() {
  clearScanPreview();
  $('#expenseModal')?.classList.add('hidden');
}

async function handleExpenseSubmit(e) {
  e.preventDefault();
  const id = $('#expId').value;
  const amount = sanitizeAmount($('#expAmount').value);
  const place = sanitizeString($('#expPlace').value, 80);
  const category = sanitizeString($('#expCategory').value, 80) || 'other';
  const date = sanitizeDate($('#expDate').value);
  const time = sanitizeTime($('#expTime')?.value);
  const payment = sanitizePayment($('#expPayment').value);
  const note = sanitizeString($('#expNote').value, 160);

  if (amount === null || !place || !date) {
    showToast('Please enter a valid amount, place, and date.');
    return;
  }

  const ts = Date.now();
  let itemToSave = null;
  if (id) {
    const idx = state.expenses.findIndex((x) => x.id === id);
    if (idx !== -1) {
      const updated = { ...state.expenses[idx], amount, place, category, date, time, payment, note, updatedAt: ts };
      state.expenses[idx] = updated;
      itemToSave = updated;
      showToast('Expense updated');
    }
  } else {
    const createdAt = buildTimestampFromDateTime(date, time, ts);
    const exp = { id: uid(), amount, place, category, date, time, payment, note, createdAt, updatedAt: ts };
    state.expenses.push(exp);
    itemToSave = exp;
    // Jump view to the month of the saved expense so the user immediately sees it
    const [y, m] = date.split('-').map(Number);
    if (y && m) {
      state.year = y;
      state.month = m - 1;
    }
    showToast(`Added ${formatMoney(amount, state.settings.currency)} at ${place}`);
  }

  // Update UI immediately (zero perceived buffer); persist locally & to cloud in background
  closeExpenseModal();
  render();

  if (itemToSave) {
    saveExpense(itemToSave)
      .then(() => refreshStorageEstimate())
      .catch(() => {});
    setTimeout(() => mirrorToFallback(state), 0);
    pushExpense(itemToSave).catch(() => {});
  }
}

async function deleteExpenseWithUndo(id) {
  const idx = state.expenses.findIndex((e) => e.id === id);
  if (idx === -1) return;
  const [removed] = state.expenses.splice(idx, 1);

  closeExpenseModal();
  render();

  deleteExpenseById(id).catch(() => {});
  setTimeout(() => mirrorToFallback(state), 0);
  removeExpense(id).catch(() => {});

  showToast(`Deleted "${removed.place}"`, () => {
    state.expenses.push(removed);
    render();
    showToast('Expense restored');
    saveExpense(removed).catch(() => {});
    setTimeout(() => mirrorToFallback(state), 0);
    pushExpense(removed).catch(() => {});
  });
}

// ---------- Custom Category Modal ----------
function openCategoryModal() {
  $('#categoryForm').reset();
  $('#catEmoji').value = '🏷️';
  $('#catColor').value = '#a67c34';
  const sug = $('#emojiSuggestions');
  sug.innerHTML = EMOJI_SUGGESTIONS.map((em) => `<button type="button" class="chip-btn" data-pick-emoji="${em}">${em}</button>`).join('');
  $('#categoryModal').classList.remove('hidden');
  setTimeout(() => $('#catName')?.focus(), 60);
}

function closeCategoryModal() {
  $('#categoryModal')?.classList.add('hidden');
}

async function handleCategorySubmit(e) {
  e.preventDefault();
  const name = sanitizeString($('#catName').value, 24);
  const emoji = sanitizeString($('#catEmoji').value, 8) || '🏷️';
  const color = sanitizeColor($('#catColor').value, '#a67c34');
  if (!name) return;

  const id = `cat_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36).slice(-4)}`;
  const cat = { id, name, emoji, color, order: state.categories.length };
  state.categories.push(cat);
  await saveCategory(cat);
  mirrorToFallback(state);
  pushCategory(cat, cat.order).catch(() => {});
  closeCategoryModal();
  render();
  showToast(`Category "${name}" added`);
}

// ---------- Quick Monthly Budget Modal ----------
function openBudgetModal() {
  $('#budgetCurrency').textContent = state.settings.currency;
  const current = Number(state.settings.monthlyBudget) || 0;
  $('#quickBudgetInput').value = current > 0 ? current : '';
  $('#budgetModal').classList.remove('hidden');
  setTimeout(() => $('#quickBudgetInput')?.focus(), 60);
}

function closeBudgetModal() {
  $('#budgetModal')?.classList.add('hidden');
}

async function handleBudgetSubmit(e) {
  e.preventDefault();
  const val = Math.max(0, Number($('#quickBudgetInput').value) || 0);
  state.settings.monthlyBudget = val;
  await saveSettings(state.settings);
  mirrorToFallback(state);
  pushSettings(state.settings).catch(() => {});
  closeBudgetModal();
  render();
  showToast(val > 0 ? `Monthly limit set to ${formatMoney(val, state.settings.currency)}` : 'Monthly limit removed');
}

// ---------- Backup & Restore ----------
async function exportFullJSON() {
  const payload = {
    app: 'Pocketry',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
    categories: state.categories,
    expenses: state.expenses,
  };
  const dateStr = getTodayISO();
  downloadTextFile(`pocketry-backup-${dateStr}.json`, JSON.stringify(payload, null, 2), 'application/json');
  state.settings.lastBackupAt = new Date().toISOString();
  await saveSettings(state.settings);
  mirrorToFallback(state);
  if (state.view === 'settings') renderSettings();
  showToast('Full backup downloaded');
}

async function handleImportJSON(file) {
  if (!file) return;
  try {
    if (file.size > MAX_IMPORT_BYTES) {
      throw new Error('Backup file is too large (max 5 MB).');
    }
    const text = await file.text();
    const data = safeJsonParse(text);
    if (!data || typeof data !== 'object' || !Array.isArray(data.expenses)) {
      throw new Error('Invalid backup file format.');
    }
    if (data.expenses.length > MAX_IMPORT_EXPENSES) {
      throw new Error(`Backup has too many entries (max ${MAX_IMPORT_EXPENSES}).`);
    }

    const cleanExpenses = data.expenses.map(sanitizeExpense).filter(Boolean);
    const cleanCategories = Array.isArray(data.categories)
      ? data.categories.slice(0, MAX_IMPORT_CATEGORIES).map(sanitizeCategory).filter(Boolean)
      : [];

    if (cleanExpenses.length === 0 && data.expenses.length > 0) {
      throw new Error('No valid expense entries found in backup.');
    }

    const choice = await openConfirmDialog({
      title: 'Restore Backup',
      message: `Found ${cleanExpenses.length} valid expense(s). Choose Merge to keep your current data and add missing entries, or Replace to swap everything.`,
      confirmLabel: 'Merge',
      altLabel: 'Replace All',
      cancelLabel: 'Cancel',
    });
    if (!choice) return;

    if (choice === true) {
      const expMap = new Map(state.expenses.map((e) => [e.id, e]));
      for (const e of cleanExpenses) expMap.set(e.id, e);
      const catMap = new Map(state.categories.map((c) => [c.id, c]));
      for (const c of cleanCategories) catMap.set(c.id, c);
      state.expenses = [...expMap.values()];
      state.categories = [...catMap.values()];
      await replaceAllData({ expenses: state.expenses, categories: state.categories, settings: state.settings });
      pushExpensesBatch(cleanExpenses).catch(() => {});
      pushSettings(state.settings).catch(() => {});
      showToast(`Merged backup (${state.expenses.length} total expenses)`);
    } else if (choice === 'alt') {
      const okReplace = await openConfirmDialog({
        title: 'Replace All Data?',
        message: 'This will replace all current expenses on this device with the imported backup.',
        confirmLabel: 'Replace',
        danger: true,
      });
      if (!okReplace) return;
      state.expenses = cleanExpenses;
      state.categories = cleanCategories.length ? cleanCategories : [...DEFAULT_CATEGORIES];
      state.settings = sanitizeSettings(data.settings, state.settings);
      await replaceAllData({ expenses: state.expenses, categories: state.categories, settings: state.settings });
      replaceCloudData({ expenses: state.expenses, categories: state.categories, settings: state.settings }).catch(() => {});
      applyTheme(state.settings.theme);
      applyPrivacy();
      showToast(`Restored ${state.expenses.length} expenses`);
    }
    await refreshStorageEstimate();
    render();
  } catch (err) {
    showToast(`Import failed: ${sanitizeString(err?.message || 'Invalid file', 80)}`);
  }
}

async function refreshStorageEstimate() {
  const est = await getStorageEstimate();
  state.storage.usage = est.usage;
  state.storage.quota = est.quota;
}

// ---------- Global Event Delegation ----------
function bindEvents() {
  document.addEventListener('click', async (e) => {
    // Independent Bar Chart toggle (Daily / Monthly)
    const barToggle = e.target.closest('[data-chart-bar]');
    if (barToggle) {
      state.charts.barMode = barToggle.dataset.chartBar === 'monthly' ? 'monthly' : 'daily';
      renderInsights();
      return;
    }

    // Independent Line Chart toggle (Daily / Monthly)
    const lineToggle = e.target.closest('[data-chart-line]');
    if (lineToggle) {
      state.charts.lineMode = lineToggle.dataset.chartLine === 'monthly' ? 'monthly' : 'daily';
      renderInsights();
      return;
    }

    // Line chart point click -> show readout
    const pt = e.target.closest('.line-point');
    if (pt) {
      const readout = $('#lineChartReadout');
      if (readout) {
        readout.textContent = `${pt.dataset.chartLabel}: ${fmtMoney(Number(pt.dataset.dayTotal) || 0)}`;
      }
      return;
    }

    // Daily/Monthly bar chart click -> show day/month readout (and jump to day filter on Home)
    const bar = e.target.closest('.daily-bar');
    if (bar) {
      const dLabel = bar.dataset.chartLabel || bar.dataset.dayDate;
      const dDate = bar.dataset.dayDate;
      const dTotal = Number(bar.dataset.dayTotal) || 0;
      const readout = state.view === 'home' ? $('#homeBarReadout') : $('#barChartReadout');
      if (readout) {
        readout.textContent = `${dLabel}: ${fmtMoney(dTotal)}`;
      }
      if (dTotal > 0 && state.view === 'home' && dDate) {
        state.filters.dayDate = dDate;
        state.filters.sort = 'newest';
        switchView('history');
      }
      return;
    }

    // Expense row click -> edit
    const expBtn = e.target.closest('[data-edit-id]');
    if (expBtn) {
      openExpenseModal(expBtn.dataset.editId);
      return;
    }

    // Pick category in modal
    const pickCat = e.target.closest('[data-pick-cat]');
    if (pickCat) {
      renderCategoryPicker(pickCat.dataset.pickCat);
      return;
    }

    // Quick add amount chips
    const amtChip = e.target.closest('[data-add-amount]');
    if (amtChip) {
      const input = $('#expAmount');
      const cur = parseFloat(input.value) || 0;
      input.value = cur + Number(amtChip.dataset.addAmount);
      input.focus();
      return;
    }

    // Pick emoji suggestion
    const pickEmoji = e.target.closest('[data-pick-emoji]');
    if (pickEmoji) {
      $('#catEmoji').value = pickEmoji.dataset.pickEmoji;
      return;
    }

    // Quick budget preset chips
    const bChip = e.target.closest('[data-set-budget]');
    if (bChip) {
      $('#quickBudgetInput').value = bChip.dataset.setBudget;
      $('#quickBudgetInput').focus();
      return;
    }

    // Auth mode tabs (Log In / Create Account)
    const authTab = e.target.closest('.auth-tab');
    if (authTab && authTab.dataset.authMode) {
      setAuthMode(authTab.dataset.authMode);
      return;
    }

    // Show/Hide password toggle inside Auth screen
    const pwBtn = e.target.closest('[data-toggle-pw]');
    if (pwBtn) {
      const target = document.getElementById(pwBtn.dataset.togglePw);
      if (target) {
        const show = target.type === 'password';
        target.type = show ? 'text' : 'password';
        pwBtn.textContent = show ? 'Hide' : 'Show';
        pwBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      }
      return;
    }

    // 4-option permission choice buttons
    const permBtn = e.target.closest('[data-perm-choice]');
    if (permBtn) {
      closePermissionModal(permBtn.dataset.permChoice);
      return;
    }

    // Open permission chooser in Settings
    const managePerm = e.target.closest('[data-manage-perm]');
    if (managePerm) {
      openPermissionSettingsModal(managePerm.dataset.managePerm);
      return;
    }

    // Delete custom category
    const delCat = e.target.closest('[data-del-cat]');
    if (delCat) {
      const id = delCat.dataset.delCat;
      const cat = getCategory(id);
      const ok = await openConfirmDialog({
        title: `Delete "${cat.name}"?`,
        message: 'Existing expenses in this category will remain saved under Other.',
        confirmLabel: 'Delete Category',
        danger: true,
      });
      if (!ok) return;
      state.categories = state.categories.filter((c) => c.id !== id);
      await deleteCategoryById(id);
      mirrorToFallback(state);
      removeCategory(id).catch(() => {});
      render();
      showToast(`Deleted category "${cat.name}"`);
      return;
    }

    // Nav buttons
    const navBtn = e.target.closest('.nav-item, .bnav-item');
    if (navBtn && navBtn.dataset.view) {
      switchView(navBtn.dataset.view);
      return;
    }

    // Action buttons
    const actEl = e.target.closest('[data-action]');
    if (!actEl) return;
    const action = actEl.dataset.action;

    switch (action) {
      case 'open-add':
        openExpenseModal(null);
        break;
      case 'close-modal':
        closeExpenseModal();
        break;
      case 'trigger-scan':
        await openGalleryWithPermission();
        break;
      case 'trigger-camera':
        await openCameraWithPermission();
        break;
      case 'close-camera':
        closeCameraModal();
        break;
      case 'flip-camera':
        cameraFacingMode = cameraFacingMode === 'environment' ? 'user' : 'environment';
        try {
          await startCameraStream(cameraFacingMode);
        } catch {
          showToast('Could not switch camera on this device.');
        }
        break;
      case 'capture-photo':
        await captureCameraPhoto();
        break;
      case 'clear-scan':
        lastOriginalReceiptFile = null;
        clearScanPreview();
        break;
      case 'edit-receipt': {
        if (!lastOriginalReceiptFile) {
          showToast('Upload a screenshot first to edit it.');
          break;
        }
        const wasReviewOpen = !$('#ocrReviewModal')?.classList.contains('hidden');
        if (wasReviewOpen) closeOcrReviewModal();
        const edited = await openImageEditor(lastOriginalReceiptFile);
        if (edited) {
          await handleReceiptScan(edited, { skipEditor: true });
        } else if (wasReviewOpen) {
          $('#ocrReviewModal')?.classList.remove('hidden');
        }
        break;
      }
      case 'pick-profile-photo':
        $('#profilePhotoInput')?.click();
        break;
      case 'remove-profile-photo':
        state.profile = await saveProfile({ ...state.profile, photo: '' });
        updateSidebarAccount();
        renderSettings();
        showToast('Profile photo removed');
        break;
      case 'close-ocr-review':
        closeOcrReviewModal();
        break;
      case 'ocr-edit-in-form':
        applyOcrReviewToMainForm();
        break;
      case 'delete-editing': {
        const id = $('#expId').value;
        if (id) deleteExpenseWithUndo(id);
        break;
      }
      case 'open-cat-modal':
        openCategoryModal();
        break;
      case 'close-cat-modal':
        closeCategoryModal();
        break;
      case 'close-confirm-modal':
        closeConfirmModal(false);
        break;
      case 'toggle-privacy':
        state.settings.hideAmounts = !state.settings.hideAmounts;
        applyPrivacy();
        await saveSettings(state.settings);
        mirrorToFallback(state);
        pushSettings(state.settings).catch(() => {});
        render();
        break;
      case 'open-auth':
        openAuthOverlay({ allowClose: true, mode: 'login' });
        break;
      case 'close-auth':
        closeAuthOverlay();
        break;
      case 'auth-forgot': {
        const email = sanitizeString($('#loginEmail')?.value, 120);
        if (!email) {
          showAuthAlert('Enter your email above first, then click Forgot password?.', 'info');
          $('#loginEmail')?.focus();
          break;
        }
        try {
          await sendPasswordReset(email);
          showAuthAlert(`Password reset link sent to ${email}. Check your inbox & spam folder.`, 'success');
        } catch (err) {
          showAuthAlert(friendlyAuthError(err));
        }
        break;
      }
      case 'cloud-sign-in':
        try {
          await signInWithGoogle();
        } catch (err) {
          const msg = isCloudConfigured()
            ? friendlyAuthError(err)
            : 'Account sign-in is currently unavailable. Please try again shortly.';
          showAuthAlert(msg);
          showToast(msg);
        }
        break;
      case 'open-profile':
        switchView('settings');
        setTimeout(() => {
          const card = $('#personalDetailsCard');
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('card-focus');
            setTimeout(() => card.classList.remove('card-focus'), 1600);
          }
          $('#profName')?.focus({ preventScroll: true });
        }, 80);
        break;
      case 'cloud-sign-out': {
        const confirmed = await openConfirmDialog({
          title: 'Log Out?',
          message: 'Are you sure you want to log out? Your data stays safely saved in your account.',
          confirmLabel: 'Log Out',
          cancelLabel: 'Cancel',
          danger: true,
        });
        if (!confirmed) break;
        const oldUid = state.cloud.user?.uid;
        await signOutCloud();
        if (oldUid) {
          await clearScopeData(oldUid);
        }
        state.cloud.user = null;
        state.cloud.guestPendingCount = 0;
        setActiveScope(null);
        resetInMemoryData();
        applyTheme(state.settings.theme);
        applyPrivacy();
        render();
        openAuthOverlay({ allowClose: !isCloudConfigured(), mode: 'login' });
        showToast('Successfully logged out');
        break;
      }
      case 'cloud-sync-now':
        try {
          const res = await syncOwnScopeToCloud(state.expenses, state.categories, state.settings);
          showToast(res.uploaded > 0 ? `Synced ${res.uploaded} new item(s) to Cloud!` : 'All data is already synced');
        } catch {
          showToast('Sync failed — check connection & Firestore rules');
        }
        break;
      case 'import-guest-data': {
        if (!state.cloud.user) break;
        const guestExps = await readGuestExpensesForMigration();
        if (!guestExps.length) {
          state.cloud.guestPendingCount = 0;
          renderSettings();
          break;
        }
        const ok = await openConfirmDialog({
          title: `Import ${guestExps.length} Local Entry${guestExps.length === 1 ? '' : 'ies'}?`,
          message: 'Only import these if they belong to YOU. They will be moved into your private account and cleared from offline guest storage.',
          confirmLabel: 'Import to My Account',
        });
        if (!ok) break;
        const map = new Map(state.expenses.map((e) => [e.id, e]));
        for (const e of guestExps) map.set(e.id, e);
        state.expenses = [...map.values()];
        await replaceAllData({ expenses: state.expenses, categories: state.categories, settings: state.settings });
        await pushExpensesBatch(guestExps).catch(() => {});
        await clearScopeData(null);
        state.cloud.guestPendingCount = 0;
        render();
        showToast(`Imported ${guestExps.length} entries into your private account!`);
        break;
      }
      case 'open-budget-modal':
        openBudgetModal();
        break;
      case 'close-budget-modal':
        closeBudgetModal();
        break;
      case 'clear-budget':
        state.settings.monthlyBudget = 0;
        await saveSettings(state.settings);
        mirrorToFallback(state);
        closeBudgetModal();
        render();
        showToast('Monthly limit removed');
        break;
      case 'prev-month':
        changeMonth(-1);
        break;
      case 'next-month':
        changeMonth(1);
        break;
      case 'this-month': {
        const liveNow = getNow();
        state.year = liveNow.getFullYear();
        state.month = liveNow.getMonth();
        state.filters.dayDate = '';
        render();
        break;
      }
      case 'toggle-theme':
        state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
        applyTheme(state.settings.theme);
        await saveSettings(state.settings);
        mirrorToFallback(state);
        pushSettings(state.settings).catch(() => {});
        if (state.view === 'settings') renderSettings();
        break;
      case 'toggle-streak-widget': {
        const next = !isStreakWidgetEnabled();
        setStreakWidgetEnabled(next);
        if (state.view === 'settings') renderSettings();
        else if (state.view === 'home') renderHome();
        showToast(next ? 'Streak widget turned on for this device' : 'Streak widget hidden on this device');
        break;
      }
      case 'hide-streak-widget':
        setStreakWidgetEnabled(false);
        if (state.view === 'home') renderHome();
        showToast('Streak widget hidden (turn it on anytime in Settings)');
        break;
      case 'go-view':
        switchView(actEl.dataset.view);
        break;
      case 'go-budget':
        switchView('settings');
        setTimeout(() => $('#settingBudget')?.focus(), 120);
        break;
      case 'save-budget': {
        const val = Math.max(0, Number($('#settingBudget').value) || 0);
        state.settings.monthlyBudget = val;
        await saveSettings(state.settings);
        mirrorToFallback(state);
        pushSettings(state.settings).catch(() => {});
        showToast(val > 0 ? `Monthly budget set to ${formatMoney(val, state.settings.currency)}` : 'Monthly budget removed');
        render();
        break;
      }
      case 'clear-filters':
        state.filters = { query: '', category: 'all', payment: 'all', sort: 'newest', dayDate: '' };
        renderHistory();
        break;
      case 'clear-day-filter':
        state.filters.dayDate = '';
        renderHistory();
        break;
      case 'export-month-csv': {
        const list = getFilteredHistory();
        if (!list.length) {
          showToast('No expenses to export');
          return;
        }
        const key = getMonthKey(state.year, state.month);
        downloadTextFile(`pocketry-${key}.csv`, expensesToCSV(list, state.categories), 'text/csv;charset=utf-8');
        showToast('CSV exported');
        break;
      }
      case 'export-all-csv': {
        if (!state.expenses.length) {
          showToast('No expenses to export yet');
          return;
        }
        downloadTextFile(`pocketry-all-${getTodayISO()}.csv`, expensesToCSV(state.expenses, state.categories), 'text/csv;charset=utf-8');
        showToast('All expenses exported as CSV');
        break;
      }
      case 'export-json':
        await exportFullJSON();
        break;
      case 'import-json':
        $('#importFileInput').click();
        break;
      case 'wipe-all': {
        const ok = await openConfirmDialog({
          title: 'Delete All Expenses?',
          message: 'This permanently removes every saved expense on this device' + (state.cloud.user ? ' and in your cloud account' : '') + '. Download a JSON backup first if you want a copy.',
          confirmLabel: 'Delete All',
          danger: true,
          requireText: 'DELETE',
        });
        if (ok) {
          state.expenses = [];
          await clearAllExpensesOnly();
          mirrorToFallback(state);
          await clearCloudExpenses().catch(() => {});
          await refreshStorageEstimate();
          render();
          showToast('All expenses deleted');
        }
        break;
      }
      case 'install-app': {
        if (!state.deferredInstallPrompt) {
          await openConfirmDialog({
            title: 'Install Pocketry',
            message:
              'On Laptop (Chrome/Edge): click the install icon in the address bar. On Android (Chrome): tap ⋮ menu → Add to Home screen / Install app. On iPhone (Safari): tap Share → Add to Home Screen.',
            confirmLabel: 'Got it',
            cancelLabel: 'Close',
          });
          return;
        }
        state.deferredInstallPrompt.prompt();
        const choice = await state.deferredInstallPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          showToast('Pocketry installed!');
        }
        state.deferredInstallPrompt = null;
        updateInstallUI();
        break;
      }
      case 'dismiss-install':
        state.settings.installDismissed = true;
        await saveSettings(state.settings);
        updateInstallUI();
        break;
    }
  });

  // Backdrop click closes modals
  $('#expenseModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'expenseModal') closeExpenseModal();
  });
  $('#categoryModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'categoryModal') closeCategoryModal();
  });
  $('#budgetModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'budgetModal') closeBudgetModal();
  });
  $('#confirmModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'confirmModal') closeConfirmModal(false);
  });
  $('#cameraModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'cameraModal') closeCameraModal();
  });
  $('#permissionModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'permissionModal') closePermissionModal('cancel');
  });
  $('#ocrReviewModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'ocrReviewModal') closeOcrReviewModal();
  });
  window.addEventListener('beforeunload', stopCameraStream);

  // Safe image fallback listeners (no inline onerror handlers, CSP compliant)
  document.querySelectorAll('img[data-fallback-src]').forEach((img) => {
    img.addEventListener(
      'error',
      () => {
        const fb = img.dataset.fallbackSrc;
        if (fb && img.getAttribute('src') !== fb) img.setAttribute('src', fb);
      },
      { once: true },
    );
  });

  // Forms
  $('#expenseForm')?.addEventListener('submit', handleExpenseSubmit);
  $('#categoryForm')?.addEventListener('submit', handleCategorySubmit);
  $('#budgetForm')?.addEventListener('submit', handleBudgetSubmit);
  $('#ocrReviewForm')?.addEventListener('submit', handleOcrReviewSubmit);

  $('#loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isCloudConfigured()) {
      showAuthAlert('Account sign-in is currently unavailable. Please try again shortly.', 'info');
      return;
    }
    const email = sanitizeString($('#loginEmail').value, 120);
    const password = $('#loginPassword').value;
    const btn = $('#loginSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Logging in…';
    showAuthAlert('');
    try {
      await signInWithEmail(email, password);
      $('#loginForm').reset();
    } catch (err) {
      showAuthAlert(friendlyAuthError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Log In';
    }
  });

  $('#signupForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isCloudConfigured()) {
      showAuthAlert('Account sign-in is currently unavailable. Please try again shortly.', 'info');
      return;
    }
    const name = sanitizeString($('#signupName').value, 40);
    const email = sanitizeString($('#signupEmail').value, 120);
    const password = $('#signupPassword').value;
    const confirmPw = $('#signupConfirm').value;
    if (password.length < 6) {
      showAuthAlert('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPw) {
      showAuthAlert('Passwords do not match. Please check and try again.');
      return;
    }
    const btn = $('#signupSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Creating account…';
    showAuthAlert('');
    try {
      await signUpWithEmail(name, email, password);
      $('#signupForm').reset();
      showToast('Welcome to Pocketry! Your private account is ready.');
    } catch (err) {
      showAuthAlert(friendlyAuthError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create Private Account';
    }
  });

  // Real-time month calendar picker
  const monthInput = $('#monthCalendarInput');
  monthInput?.addEventListener('change', (e) => {
    const val = String(e.target.value || '');
    const m = /^(\d{4})-(\d{2})$/.exec(val);
    if (!m) return;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (y >= 1970 && y <= 2100 && mo >= 1 && mo <= 12) {
      state.year = y;
      state.month = mo - 1;
      state.filters.dayDate = '';
      render();
    }
  });
  monthInput?.addEventListener('click', () => {
    try {
      if (typeof monthInput.showPicker === 'function') monthInput.showPicker();
    } catch {
      // Native click fallback handles older browsers
    }
  });

  // Automatic real-time date/month/greeting rollover when app stays open across hours or midnight
  const checkDateRollover = () => {
    const todayNow = getTodayISO();
    const greetNow = getGreetingBase();
    let needsRender = false;
    if (todayNow !== lastSeenDayISO) {
      const [prevY, prevM] = lastSeenDayISO.split('-').map(Number);
      const wasViewingCurrent = state.year === prevY && state.month === prevM - 1;
      lastSeenDayISO = todayNow;
      if (wasViewingCurrent) {
        const liveNow = getNow();
        state.year = liveNow.getFullYear();
        state.month = liveNow.getMonth();
      }
      needsRender = true;
    }
    if (greetNow !== lastSeenGreeting) {
      lastSeenGreeting = greetNow;
      needsRender = true;
    }
    if (needsRender) render();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkDateRollover();
  });
  window.addEventListener('focus', checkDateRollover);
  setInterval(checkDateRollover, 60000);

  // Payment screenshot OCR input (Upload/Gallery, Live Camera, drag-and-drop & clipboard paste)
  $('#receiptFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    try {
      if (file) await handleReceiptScan(file);
    } finally {
      e.target.value = '';
    }
  });
  $('#cameraFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    try {
      if (file) await handleReceiptScan(file);
    } finally {
      e.target.value = '';
    }
  });

  const scanDropZone = $('#scanDropZone');
  if (scanDropZone) {
    scanDropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      scanDropZone.classList.add('drag-over');
    });
    scanDropZone.addEventListener('dragleave', () => scanDropZone.classList.remove('drag-over'));
    scanDropZone.addEventListener('drop', async (e) => {
      e.preventDefault();
      scanDropZone.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) await handleReceiptScan(file);
    });
  }

  document.addEventListener('paste', async (e) => {
    const modalOpen = !$('#expenseModal')?.classList.contains('hidden');
    if (!modalOpen) return;
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await handleReceiptScan(file);
        }
        break;
      }
    }
  });

  // Import file input
  $('#importFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    await handleImportJSON(file);
    e.target.value = '';
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const authOpen = !$('#authOverlay')?.classList.contains('hidden');
    if (e.key === 'Escape') {
      if (isImageEditorOpen()) {
        cancelImageEditor();
        return;
      }
      if (!$('#ocrReviewModal')?.classList.contains('hidden')) {
        closeOcrReviewModal();
        return;
      }
      if (!$('#permissionModal')?.classList.contains('hidden')) {
        closePermissionModal('cancel');
        return;
      }
      if (!$('#cameraModal')?.classList.contains('hidden')) {
        closeCameraModal();
        return;
      }
      closeExpenseModal();
      closeCategoryModal();
      closeBudgetModal();
      closeConfirmModal(false);
      if (authOpen && !$('#authCloseBtn')?.classList.contains('hidden')) closeAuthOverlay();
      return;
    }
    if (authOpen) return;
    const tag = document.activeElement?.tagName;
    if ((e.key === 'n' || e.key === 'N') && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      e.preventDefault();
      openExpenseModal(null);
    }
  });

  // PWA install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    updateInstallUI();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    updateInstallUI();
    showToast('Pocketry installed on your device!');
  });

  window.addEventListener('online', updateOnlineUI);
  window.addEventListener('offline', updateOnlineUI);
}

async function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    try {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !reloaded) {
          reloaded = true;
          window.location.reload();
        }
      });
      const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          reg.update().catch(() => {});
        }
      });
    } catch {
      // SW optional during non-secure preview
    }
  }
}

async function init() {
  bindEvents();
  updateOnlineUI();

  // Start in guest scope until an authenticated user confirms their identity
  setActiveScope(null);
  const data = await loadAllData();
  state.expenses = data.expenses;
  state.categories = data.categories;
  state.settings = data.settings;
  state.storage.usingFallback = data.usingFallback;
  state.profile = await loadProfile();

  applyTheme(state.settings.theme);
  applyPrivacy();

  const persistRes = await requestPersistentStorage();
  state.storage.persisted = persistRes.persisted;
  await refreshStorageEstimate();

  render();
  updateInstallUI();
  registerServiceWorker();

  // Initialize multi-user Firebase Auth & per-user Firestore Sync (when configured)
  initCloud({
    onStatusChange: ({ status, user, message }) => {
      state.cloud.status = status;
      state.cloud.user = user || null;
      state.cloud.message = message || '';
      updateStorageBadge();
      if (state.view === 'settings') renderSettings();
    },
    onSignedIn: async (user) => {
      // Strictly isolate local cache per UID before loading any data
      resetInMemoryData();
      setActiveScope(user.uid);
      const userLocal = await loadAllData();
      state.expenses = userLocal.expenses;
      state.categories = userLocal.categories;
      state.settings = userLocal.settings;
      state.storage.usingFallback = userLocal.usingFallback;
      state.profile = await loadProfile();
      state.cloud.guestPendingCount = await peekGuestExpenseCount();

      applyTheme(state.settings.theme);
      applyPrivacy();
      closeAuthOverlay();
      await refreshStorageEstimate();
      render();

      try {
        await syncOwnScopeToCloud(state.expenses, state.categories, state.settings);
      } catch {
        // Non-fatal — snapshot listener handles live sync
      }
    },
    onSignedOut: async () => {
      if (isCloudConfigured()) {
        resetInMemoryData();
        setActiveScope(null);
        render();
        openAuthOverlay({ allowClose: false, mode: 'login' });
      }
    },
    onExpensesSnapshot: (list) => {
      if (!state.cloud.user) return;
      state.expenses = list;
      render();
      replaceAllData({ expenses: state.expenses, categories: state.categories, settings: state.settings }).catch(() => {});
    },
    onCategoriesSnapshot: (list) => {
      if (!state.cloud.user) return;
      list.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      state.categories = list;
      render();
      replaceAllData({ expenses: state.expenses, categories: state.categories, settings: state.settings }).catch(() => {});
    },
    onSettingsSnapshot: (settings) => {
      if (!state.cloud.user) return;
      state.settings = { ...state.settings, ...settings };
      applyTheme(state.settings.theme);
      applyPrivacy();
      render();
      saveSettings(state.settings).catch(() => {});
      setTimeout(() => mirrorToFallback(state), 0);
    },
  });
}

init();
