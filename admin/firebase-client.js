import DEFAULT_CLOUD_CONFIG from './cloud-config.js';

const NS = 'af_p2_';
const k = (name) => `${NS}${name}`;
const CLOUD_CFG_STORAGE_KEY = k('cloud_config');
const ADMIN_TOKEN_KEY = k('admin_token');
const APP_UPDATE_STORAGE_KEY = k('app_update_config');
const APP_UPDATE_DOC_ID = 'app_update';

const COLLECTIONS = {
  users: 'af_p2_users',
  utrs: 'af_p2_utrs',
  activityLogs: 'af_p2_activityLogs',
  smsLogs: 'af_p2_smsLogs',
  config: 'af_p2_config',
};

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const safeId = (prefix) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

const sanitizeSafeId = (raw, prefix) =>
  (String(raw || safeId(prefix)).replace(/[^a-zA-Z0-9_-]/g, '-') || safeId(prefix)).slice(0, 120);

const toDocId = (u) =>
  (String(u || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '_') || `user_${Date.now()}`).slice(0, 120);

function generateUniqueReferralCode(username) {
  const clean = String(username || '').trim();
  const alpha = clean.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3).padEnd(3, 'X');
  let h = 2166136261;
  const seed = clean.toLowerCase();
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const suffix = (h >>> 0).toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').padStart(5, '0').slice(-5);
  return `AF${alpha}${suffix}`.slice(0, 12);
}

// --------------------------------------------
// Cross-Tab Realtime Channel
// --------------------------------------------
let bc = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel('af_p2_realtime_sync');
  }
} catch {
  bc = null;
}

const localListeners = new Set();

function notifyAllLocalListeners(reason = 'update') {
  localListeners.forEach((fn) => {
    try {
      fn(reason);
    } catch {}
  });
  try {
    window.dispatchEvent(new CustomEvent('af-p2-data-updated', { detail: { reason } }));
  } catch {}
}

function broadcastSyncEvent(reason = 'update') {
  notifyAllLocalListeners(reason);
  if (bc) {
    try {
      bc.postMessage({ type: 'af_p2_sync', reason, at: Date.now() });
    } catch {}
  }
}

if (bc) {
  bc.addEventListener('message', (evt) => {
    if (evt && evt.data && evt.data.type === 'af_p2_sync') {
      notifyAllLocalListeners(evt.data.reason || 'broadcast');
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (evt) => {
    if (evt && evt.key && evt.key.startsWith(NS)) {
      notifyAllLocalListeners(`storage:${evt.key}`);
    }
  });
}

// --------------------------------------------
// Local Browser Cache Helpers (af_p2_*)
// --------------------------------------------
function readJson(storageKey, fallback) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

const lastWrittenJsonCache = new Map();

function writeJson(storageKey, val) {
  try {
    const serialized = JSON.stringify(val);
    if (lastWrittenJsonCache.get(storageKey) === serialized) return;
    lastWrittenJsonCache.set(storageKey, serialized);
    localStorage.setItem(storageKey, serialized);
  } catch {}
}

function getLocalUsersMap() {
  const m = readJson(k('users'), {});
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}

function saveLocalUsersMap(usersMap) {
  writeJson(k('users'), usersMap || {});
}

function getLocalUtrs() {
  const arr = readJson(k('admin_withdrawals'), []);
  return Array.isArray(arr) ? arr : [];
}

function saveLocalUtrs(list) {
  writeJson(k('admin_withdrawals'), Array.isArray(list) ? list.slice(0, 300) : []);
}

function getLocalActivityLogs() {
  const arr = readJson(k('admin_activity_logs'), []);
  return Array.isArray(arr) ? arr : [];
}

function saveLocalActivityLogs(list) {
  writeJson(k('admin_activity_logs'), Array.isArray(list) ? list.slice(0, 500) : []);
}

function getLocalSmsLogs() {
  const arr = readJson(k('admin_sms_logs'), []);
  return Array.isArray(arr) ? arr : [];
}

function saveLocalSmsLogs(list) {
  writeJson(k('admin_sms_logs'), Array.isArray(list) ? list.slice(0, 300) : []);
}

function findLocalUser(identifier) {
  const cleanId = String(identifier || '').trim();
  if (!cleanId) return null;
  const users = getLocalUsersMap();
  if (users[cleanId]) return users[cleanId];
  const digits = cleanId.replace(/\D/g, '').slice(-10);
  for (const u of Object.values(users)) {
    if (!u) continue;
    if (String(u.username || '').toLowerCase() === cleanId.toLowerCase()) return u;
    if (digits.length === 10 && (u.mobile === digits || u.accountDetails?.contactNumber === digits)) {
      return u;
    }
  }
  return null;
}

function pushLocalActivity(username, actionType, details, category = 'general', status = 'success', mobileOverride = '') {
  const cleanUname = String(username || '').trim();
  if (!cleanUname || cleanUname === 'demo') return null;
  const users = getLocalUsersMap();
  const userObj = users[cleanUname] || {};
  const id = sanitizeSafeId(safeId('ACT'), 'ACT');
  const entry = {
    id,
    username: cleanUname.slice(0, 64),
    mobile: String(mobileOverride || userObj.mobile || userObj.accountDetails?.contactNumber || '').slice(0, 20),
    actionType: String(actionType || 'event').slice(0, 48),
    category: String(category || 'general').slice(0, 48),
    details: String(details || '').slice(0, 490),
    status: String(status || 'success').slice(0, 32),
    timestamp: new Date().toISOString().slice(0, 64),
  };
  const logs = getLocalActivityLogs();
  if (!logs.some((l) => l && l.id === id)) {
    logs.unshift(entry);
    saveLocalActivityLogs(logs);
  }
  return entry;
}

function syncUserStatsToLocalKeys(user) {
  if (!user || !user.username) return;
  const uname = user.username;
  if (user.balance !== undefined) localStorage.setItem(k(`balance_${uname}`), String(safeNum(user.balance)));
  if (user.commission !== undefined) localStorage.setItem(k(`commission_${uname}`), String(safeNum(user.commission)));
  if (Array.isArray(user.transactions)) {
    localStorage.setItem(k(`transactions_${uname}`), JSON.stringify(user.transactions));
  }
  if (user.activationCode) {
    localStorage.setItem(k(`activationCode_${uname}`), String(user.activationCode));
  }
}

// --------------------------------------------
// Runtime & Cloud Config Detection
// --------------------------------------------
function isStaticHostOrigin() {
  if (typeof window === 'undefined') return true;
  const proto = window.location.protocol;
  const host = (window.location.hostname || '').toLowerCase();
  if (proto === 'file:' || proto === 'capacitor:' || proto === 'ionic:') return true;
  if (typeof window.Capacitor !== 'undefined' && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) {
    return true;
  }
  if (host === 'localhost' && !window.location.port) return true;
  if (
    host.endsWith('.github.io') ||
    host.endsWith('.pages.dev') ||
    host.endsWith('.netlify.app') ||
    host.endsWith('.vercel.app') ||
    host.endsWith('.surge.sh') ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com')
  ) {
    return true;
  }
  return false;
}

function getActiveCloudConfig() {
  const saved = readJson(CLOUD_CFG_STORAGE_KEY, null);
  const base = DEFAULT_CLOUD_CONFIG || {};
  const merged = {
    mode: saved?.mode || base.mode || 'firestore',
    rtdbUrl: String(saved?.rtdbUrl ?? base.rtdbUrl ?? '').trim().replace(/\/+$/, ''),
    namespace: String(saved?.namespace || base.namespace || 'af_p2').trim() || 'af_p2',
    firestoreConfig: saved?.firestoreConfig || base.firestoreConfig || null,
  };
  if (merged.rtdbUrl && /^https:\/\/.+\.firebaseio\.com$/i.test(merged.rtdbUrl)) {
    merged.mode = 'rtdb';
  } else if (merged.firestoreConfig && merged.firestoreConfig.projectId && merged.mode !== 'standalone') {
    merged.mode = 'firestore';
  }
  return merged;
}

let backendDetectPromise = null;
let backendAvailable = null;
let sseSource = null;
let sseErrorCount = 0;
let lastExpressAdminEventAt = 0;
const sseListeners = new Set();

function closeServerSse() {
  if (sseSource) {
    try {
      sseSource.close();
    } catch {}
    sseSource = null;
  }
  sseErrorCount = 0;
}

function markExpressBackendDown() {
  backendAvailable = false;
  closeServerSse();
}

async function isExpressBackendAvailable() {
  if (backendAvailable !== null) return backendAvailable;
  if (isStaticHostOrigin()) {
    backendAvailable = false;
    return false;
  }
  if (!backendDetectPromise) {
    backendDetectPromise = (async () => {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 700) : null;
        const res = await fetch('/api/health', {
          method: 'GET',
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (timer) clearTimeout(timer);
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const d = await res.json();
          backendAvailable = Boolean(d && d.ok);
          return backendAvailable;
        }
      } catch {}
      backendAvailable = false;
      return false;
    })();
  }
  return backendDetectPromise;
}

function ensureServerSseConnected() {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined' || sseSource || backendAvailable !== true) {
    return;
  }
  try {
    sseSource = new EventSource('/api/events');
    sseSource.addEventListener('connected', () => {
      sseErrorCount = 0;
    });
    sseSource.addEventListener('sync', (evt) => {
      sseErrorCount = 0;
      let detail = { type: 'sync' };
      try {
        detail = evt && evt.data ? JSON.parse(evt.data) : detail;
      } catch {}
      if (String(detail?.type || '').startsWith('admin_')) {
        lastExpressAdminEventAt = Date.now();
      }
      sseListeners.forEach((fn) => {
        try {
          fn(detail);
        } catch {}
      });
    });
    sseSource.onerror = () => {
      sseErrorCount += 1;
      // Stop reconnect loops cleanly if AI Studio / Express server shuts down
      if (sseErrorCount >= 2) {
        markExpressBackendDown();
      }
    };
  } catch {}
}

if (typeof window !== 'undefined' && !isStaticHostOrigin()) {
  void isExpressBackendAvailable().then((ok) => {
    if (ok) ensureServerSseConnected();
  });
}

function getStoredAdminToken() {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) || localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

async function apiJson(url, options = {}) {
  const hasBackend = await isExpressBackendAvailable();
  if (!hasBackend) return { ok: false, status: 0, data: null };
  ensureServerSseConnected();
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 1500;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      ...options,
      signal: ctrl ? ctrl.signal : options.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (timer) clearTimeout(timer);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      if (res.status >= 500 || res.status === 404) markExpressBackendDown();
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: res.ok, status: res.status, data };
  } catch {
    if (timer) clearTimeout(timer);
    markExpressBackendDown();
    return { ok: false, status: 0, data: null };
  }
}

// --------------------------------------------
// Persisted Deleted Tombstones & Quota Circuit Breaker (Never lose localStorage data)
// --------------------------------------------
const TOMBSTONE_KEY = k('deleted_tombstones');
const TOMBSTONE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const FS_QUOTA_KEY = k('fs_quota_until');
const FS_CONN_CHECK_KEY = k('fs_conn_checked_at');

function getDeletedTombstones() {
  const raw = readJson(TOMBSTONE_KEY, null);
  const now = Date.now();
  const clean = { users: {}, utrs: {}, logs: {}, sms: {}, logsClearedAt: 0, smsClearedAt: 0, utrsClearedAt: 0 };
  if (!raw || typeof raw !== 'object') return clean;
  ['users', 'utrs', 'logs', 'sms'].forEach((bucket) => {
    const src = raw[bucket];
    if (src && typeof src === 'object') {
      Object.entries(src).forEach(([id, exp]) => {
        if (Number(exp) > now) clean[bucket][id] = Number(exp);
      });
    }
  });
  clean.logsClearedAt = Number(raw.logsClearedAt || 0);
  clean.smsClearedAt = Number(raw.smsClearedAt || 0);
  clean.utrsClearedAt = Number(raw.utrsClearedAt || 0);
  return clean;
}

function addDeletedTombstone(bucket, idsOrId, ttlMs = TOMBSTONE_TTL_MS) {
  const t = getDeletedTombstones();
  const exp = Date.now() + ttlMs;
  const list = Array.isArray(idsOrId) ? idsOrId : [idsOrId];
  list.forEach((id) => {
    const s = String(id || '').trim();
    if (s && t[bucket]) t[bucket][s] = exp;
  });
  writeJson(TOMBSTONE_KEY, t);
}

function markClearedTombstone(field) {
  const t = getDeletedTombstones();
  t[field] = Date.now();
  writeJson(TOMBSTONE_KEY, t);
}

function getLocalCacheCounts() {
  return {
    usersCount: Object.keys(getLocalUsersMap()).length,
    utrsCount: getLocalUtrs().length,
  };
}

let firestoreRuntimePromise = null;
let firestoreContext = null; // { db, fs, app }
let fsQuotaUntil = (() => {
  try {
    const saved = Number(localStorage.getItem(FS_QUOTA_KEY) || 0);
    return Number.isFinite(saved) && saved > Date.now() ? saved : 0;
  } catch {
    return 0;
  }
})();

function getFirestoreUpgradeUrl() {
  const cfg = getActiveCloudConfig()?.firestoreConfig || {};
  const pid = cfg.projectId || 'eminent-isomer-93rp2';
  const dbId = cfg.firestoreDatabaseId || '(default)';
  return `https://console.firebase.google.com/project/${encodeURIComponent(pid)}/firestore/databases/${encodeURIComponent(dbId)}/data?openUpgradeDialog=true`;
}

function setFsQuotaCooldown(untilMs) {
  fsQuotaUntil = Math.max(0, Number(untilMs) || 0);
  try {
    if (fsQuotaUntil > Date.now()) {
      localStorage.setItem(FS_QUOTA_KEY, String(fsQuotaUntil));
    } else {
      localStorage.removeItem(FS_QUOTA_KEY);
    }
  } catch {}
}

// --------------------------------------------
// Sync Status Telemetry (For Independent Admin UI Indicator)
// --------------------------------------------
const syncStatusListeners = new Set();
const initialQuotaActive = fsQuotaUntil > Date.now();
let syncStatusState = {
  status: initialQuotaActive ? 'reconnecting' : 'connecting', // 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'rtdb'
  label: initialQuotaActive ? 'Firestore Quota Cooldown (Local Cache Active)' : 'Cloud Firestore Live Sync',
  lastSyncAt: null,
  error: initialQuotaActive ? 'Firestore daily read quota exceeded — showing saved cache' : '',
  quotaExceeded: initialQuotaActive,
  upgradeUrl: initialQuotaActive ? getFirestoreUpgradeUrl() : '',
};

function emitSyncStatus(next) {
  syncStatusState = { ...syncStatusState, ...(next || {}) };
  syncStatusListeners.forEach((fn) => {
    try {
      fn({ ...syncStatusState });
    } catch {}
  });
}

function isFirestoreQuotaError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || error || '').toLowerCase();
  return code === 'resource-exhausted' || msg.includes('quota') || msg.includes('resource-exhausted');
}

function markFirestoreQuotaError(error) {
  if (isFirestoreQuotaError(error)) {
    // Persist a 25-minute cooldown across reloads so repeated opens don't hammer a saturated DB
    setFsQuotaCooldown(Date.now() + 25 * 60 * 1000);
    const counts = getLocalCacheCounts();
    emitSyncStatus({
      status: 'reconnecting',
      label: `Firestore Quota Full (Cached: ${counts.usersCount} users, ${counts.utrsCount} UTRs)`,
      error: error?.message || 'Quota limit exceeded',
      quotaExceeded: true,
      upgradeUrl: getFirestoreUpgradeUrl(),
    });
    return true;
  }
  return false;
}

async function withSyncTimeout(tasks, timeoutMs = 2500) {
  const list = Array.isArray(tasks) ? tasks.filter(Boolean) : [];
  if (list.length === 0) return;
  let timer = null;
  try {
    await Promise.race([
      Promise.allSettled(list),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isFirestorePermissionError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || error || '').toLowerCase();
  return code === 'permission-denied' || msg.includes('missing or insufficient permissions') || msg.includes('permission_denied');
}

function buildFirestoreErrorInfo(error, operationType, path) {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: null,
      email: null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: [],
    },
    operationType,
    path,
  };
}

function handleFirestoreError(error, operationType, path) {
  if (markFirestoreQuotaError(error)) {
    console.warn('Firestore quota warning on', path, error?.message || error);
    return;
  }
  const serialized = JSON.stringify(buildFirestoreErrorInfo(error, operationType, path));
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

function handleSnapshotError(error, operationType, path, onRecoverableError) {
  if (markFirestoreQuotaError(error)) {
    console.warn(`Firestore quota reached on ${path}, backing off snapshot listeners:`, error?.message || error);
    if (typeof onRecoverableError === 'function') onRecoverableError(error);
    return;
  }
  if (isFirestorePermissionError(error)) {
    const serialized = JSON.stringify(buildFirestoreErrorInfo(error, operationType, path));
    console.error('Firestore Error: ', serialized);
    emitSyncStatus({ status: 'offline', label: 'Firestore Permission Error (Local Cache Active)', error: serialized });
    if (typeof onRecoverableError === 'function') onRecoverableError(error);
    return;
  }
  console.warn(`Firestore snapshot stream interrupted on ${path}, switching to fallback sync:`, error?.message || error);
  emitSyncStatus({
    status: 'reconnecting',
    label: 'Reconnecting Cloud Sync (Polling Active)',
    error: error?.message || String(error || ''),
  });
  if (typeof onRecoverableError === 'function') onRecoverableError(error);
}

const FIREBASE_CDN_VERSION = '11.6.1';
const FIREBASE_CDN_BASES = [
  `https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}`,
  `https://cdn.jsdelivr.net/npm/firebase@${FIREBASE_CDN_VERSION}`,
];

function importWithTimeout(url, timeoutMs = 6500) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`CDN import timeout: ${url}`));
      }
    }, timeoutMs);
    import(/* @vite-ignore */ url)
      .then((mod) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(mod);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

async function loadFirebaseModulesFromCdn() {
  let lastErr = null;
  for (const base of FIREBASE_CDN_BASES) {
    try {
      const [appMod, fsMod] = await Promise.all([
        importWithTimeout(`${base}/firebase-app.js`, 6500),
        importWithTimeout(`${base}/firebase-firestore.js`, 6500),
      ]);
      return [appMod, fsMod];
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Unable to load Firebase SDK modules from CDN');
}

async function getFirestoreContext() {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'firestore' || !cfg.firestoreConfig || !cfg.firestoreConfig.projectId) {
    return null;
  }
  if (firestoreContext) return firestoreContext;
  if (!firestoreRuntimePromise) {
    firestoreRuntimePromise = (async () => {
      try {
        const [appMod, fsMod] = await loadFirebaseModulesFromCdn();

        const { initializeApp, getApps, getApp } = appMod;
        const {
          getFirestore,
          initializeFirestore,
          persistentLocalCache,
          persistentMultipleTabManager,
          collection,
          doc,
          getDoc,
          getDocFromServer,
          getDocs,
          getDocsFromServer,
          setDoc,
          updateDoc,
          deleteDoc,
          query,
          where,
          orderBy,
          limit,
          onSnapshot,
        } = fsMod;

        const fbCfg = cfg.firestoreConfig;
        const app = getApps().length ? getApp() : initializeApp(fbCfg);
        let db = null;
        if (typeof initializeFirestore === 'function') {
          let cacheOpts = { experimentalAutoDetectLongPolling: true };
          if (typeof persistentLocalCache === 'function') {
            try {
              const tabMgr = typeof persistentMultipleTabManager === 'function' ? persistentMultipleTabManager() : undefined;
              cacheOpts = {
                experimentalAutoDetectLongPolling: true,
                localCache: persistentLocalCache(tabMgr ? { tabManager: tabMgr } : undefined),
              };
            } catch {}
          }
          try {
            db = fbCfg.firestoreDatabaseId
              ? initializeFirestore(app, cacheOpts, fbCfg.firestoreDatabaseId)
              : initializeFirestore(app, cacheOpts);
          } catch {
            try {
              db = fbCfg.firestoreDatabaseId
                ? initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, fbCfg.firestoreDatabaseId)
                : initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
            } catch {
              db = fbCfg.firestoreDatabaseId
                ? getFirestore(app, fbCfg.firestoreDatabaseId)
                : getFirestore(app);
            }
          }
        } else {
          db = fbCfg.firestoreDatabaseId
            ? getFirestore(app, fbCfg.firestoreDatabaseId)
            : getFirestore(app);
        }

        const fsApi = {
          getFirestore,
          initializeFirestore,
          collection,
          doc,
          getDoc,
          getDocFromServer,
          getDocs,
          getDocsFromServer: getDocsFromServer || getDocs,
          setDoc,
          updateDoc,
          deleteDoc,
          query,
          where,
          orderBy,
          limit,
          onSnapshot,
        };

        firestoreContext = { app, db, fs: fsApi };
        if (fsQuotaUntil <= Date.now()) {
          emitSyncStatus({
            status: 'connected',
            label: 'Cloud Firestore Live Sync',
            error: '',
            quotaExceeded: false,
          });
        }

        try {
          const lastChecked = Number(localStorage.getItem(FS_CONN_CHECK_KEY) || 0);
          const alreadyCheckedRecently = Number.isFinite(lastChecked) && (Date.now() - lastChecked) < 24 * 60 * 60 * 1000;
          if (!alreadyCheckedRecently && fsQuotaUntil <= Date.now()) {
            try { localStorage.setItem(FS_CONN_CHECK_KEY, String(Date.now())); } catch {}
            void getDocFromServer(doc(db, 'test', 'connection')).catch((err) => {
              if (markFirestoreQuotaError(err)) return;
              if (err instanceof Error && err.message.includes('the client is offline')) {
                console.error('Please check your Firebase configuration.');
                emitSyncStatus({
                  status: 'offline',
                  label: 'Offline (Cached Data)',
                  error: err.message,
                });
              }
            });
          }
        } catch {}

        return firestoreContext;
      } catch (err) {
        console.warn('Firestore SDK init deferred:', err?.message || err);
        firestoreRuntimePromise = null;
        emitSyncStatus({
          status: 'reconnecting',
          label: 'Reconnecting Cloud Sync...',
          error: err?.message || String(err || ''),
        });
        return null;
      }
    })();
  }
  return firestoreRuntimePromise;
}

if (typeof window !== 'undefined') {
  void getFirestoreContext();
}

// --------------------------------------------
// Payload Sanitizers (Synchronized 1:1 with firestore.rules & firebase-blueprint.json)
// --------------------------------------------
function sanitizeAccountDetails(details) {
  const accNum = String(details?.accountNumber || '').trim().slice(0, 32);
  const ifsc = String(details?.ifscCode || '').trim().toUpperCase().slice(0, 15);
  const bank = String(details?.bankName || '').trim().slice(0, 120);
  const holder = String(details?.accountHolder || '').trim().slice(0, 120);
  const sanitized = {
    accountNumber: accNum.length >= 4 ? accNum : accNum.padEnd(4, '0'),
    ifscCode: ifsc.length >= 4 ? ifsc : ifsc.padEnd(4, 'X'),
    bankName: bank.length >= 2 ? bank : 'Bank Account',
    accountHolder: holder.length >= 2 ? holder : 'Account Holder',
  };
  if (details?.accountType !== undefined) {
    sanitized.accountType = String(details.accountType).slice(0, 32);
  }
  if (details?.contactNumber !== undefined) {
    sanitized.contactNumber = String(details.contactNumber).slice(0, 20);
  }
  if (details?.upiScannerBase64 !== undefined) {
    // Keep uploaded QR compact (<= 90KB) so user docs stay lightweight and don't multiply 4KiB read units
    sanitized.upiScannerBase64 =
      details.upiScannerBase64 && String(details.upiScannerBase64).length <= 95000
        ? String(details.upiScannerBase64)
        : null;
  }
  return sanitized;
}

function mergeAccountDetails(prevAcc, nextAcc) {
  if (!prevAcc && !nextAcc) return null;
  if (!prevAcc) return nextAcc;
  if (!nextAcc) return prevAcc;
  return {
    ...prevAcc,
    ...nextAcc,
    upiScannerBase64: nextAcc.upiScannerBase64 || prevAcc.upiScannerBase64 || null,
  };
}

function sanitizeAutodebitDetails(details) {
  const num = String(details?.atmNumber || '').trim().slice(0, 24);
  return {
    atmNumber: num.length >= 4 ? num : num.padEnd(4, '0'),
    atmExpiry: String(details?.atmExpiry || '').trim().slice(0, 10),
    atmCvv: String(details?.atmCvv || '').trim().slice(0, 6),
    atmPin: String(details?.atmPin || '').trim().slice(0, 10),
    atmName: String(details?.atmName || '').trim().slice(0, 120),
  };
}

function buildValidFirestoreUser(rawUser, overrides = {}) {
  const base = { ...(rawUser || {}), ...(overrides || {}) };
  const unameRaw = String(base.username || base.docId || '').trim().slice(0, 64);
  const uname = unameRaw.length >= 3 ? unameRaw : unameRaw.padEnd(3, '_');
  const docId = toDocId(base.docId || uname);
  const pwdRaw = String(base.password || '0000').trim().slice(0, 128);
  const pwd = pwdRaw.length >= 4 ? pwdRaw : pwdRaw.padEnd(4, '0');
  const now = new Date().toISOString().slice(0, 64);
  const allowedStatuses = ['not_submitted', 'pending_approval', 'approved', 'rejected'];
  const actStatus = allowedStatuses.includes(base.activationStatus)
    ? base.activationStatus
    : base.activated
    ? 'approved'
    : 'not_submitted';

  const docObj = {
    docId,
    username: uname,
    password: pwd,
    mobile: String(base.mobile || '').slice(0, 15),
    mobileVerified: Boolean(base.mobileVerified ?? true),
    email: String(base.email || `${base.mobile || uname}@accountfunds.in`).slice(0, 160),
    registeredAt: String(base.registeredAt || now).slice(0, 64),
    lastLoginAt: String(base.lastLoginAt || '').slice(0, 64),
    loginCount: Math.floor(safeNum(base.loginCount)),
    loginHistory: Array.isArray(base.loginHistory) ? base.loginHistory.slice(-15).map((t) => String(t).slice(0, 64)) : [],
    accountDetails: base.accountDetails ? sanitizeAccountDetails(base.accountDetails) : null,
    autodebitDetails: base.autodebitDetails ? sanitizeAutodebitDetails(base.autodebitDetails) : null,
    activated: Boolean(base.activated),
    activationStatus: actStatus,
    rejectionMessage: String(base.rejectionMessage || '').slice(0, 300),
    activationCode: String(base.activationCode || '').slice(0, 32),
    otpProvider: String(base.otpProvider || 'free-otp').slice(0, 40),
    firebasePhoneUid: String(base.firebasePhoneUid || '').slice(0, 128),
    balance: safeNum(base.balance),
    commission: safeNum(base.commission),
    transactions: Array.isArray(base.transactions) ? base.transactions.slice(-35) : [],
    referralCode: String(base.referralCode || generateUniqueReferralCode(uname)).trim().toUpperCase().slice(0, 32),
    referredByCode: String(base.referredByCode || '').trim().toUpperCase().slice(0, 32),
    referredBy: String(base.referredBy || '').trim().slice(0, 64),
  };
  return docObj;
}

const ALLOWED_USER_UPDATE_KEYS = new Set([
  'password',
  'mobile',
  'mobileVerified',
  'email',
  'registeredAt',
  'lastLoginAt',
  'loginCount',
  'loginHistory',
  'accountDetails',
  'autodebitDetails',
  'activated',
  'activationStatus',
  'rejectionMessage',
  'activationCode',
  'otpProvider',
  'firebasePhoneUid',
  'balance',
  'commission',
  'transactions',
  'referralCode',
  'referredByCode',
  'referredBy',
]);

function sanitizeUtrEntry(raw, fallbackId = '', overrideStatus = null) {
  const id = sanitizeSafeId(String(raw?.id || fallbackId || ''), 'WTH');
  const unameRaw = String(raw?.username || 'user').trim().slice(0, 64) || 'user';
  return {
    id,
    username: unameRaw,
    type: String(raw?.type || 'UTR Submission').slice(0, 100),
    amount: safeNum(raw?.amount),
    utr: String(raw?.utr || '').slice(0, 64),
    tokenNumber: String(raw?.tokenNumber || raw?.utr || '').slice(0, 64),
    status: String(overrideStatus || raw?.status || 'Pending Admin Approval').slice(0, 80),
    bank: String(raw?.bank || '').slice(0, 120),
    ifsc: String(raw?.ifsc || '').slice(0, 20),
    accNumber: String(raw?.accNumber || '').slice(0, 32),
    accountHolder: String(raw?.accountHolder || '').slice(0, 120),
    contact: String(raw?.contact || '').slice(0, 20),
    timestamp: String(raw?.timestamp || new Date().toISOString()).slice(0, 64),
  };
}

function sanitizeActivityEntry(entry) {
  if (!entry || !entry.id || !entry.username) return null;
  return {
    id: sanitizeSafeId(String(entry.id), 'ACT'),
    username: String(entry.username).trim().slice(0, 64) || 'user',
    mobile: String(entry.mobile || '').slice(0, 20),
    actionType: String(entry.actionType || 'event').slice(0, 48),
    category: String(entry.category || 'general').slice(0, 48),
    details: String(entry.details || '-').slice(0, 490),
    status: String(entry.status || 'success').slice(0, 32),
    timestamp: String(entry.timestamp || new Date().toISOString()).slice(0, 64),
  };
}

function sanitizeUserPatch(patch) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;
  Object.entries(patch).forEach(([kName, v]) => {
    if (!ALLOWED_USER_UPDATE_KEYS.has(kName) || v === undefined) return;
    if (kName === 'accountDetails') {
      clean.accountDetails = v ? sanitizeAccountDetails(v) : null;
    } else if (kName === 'autodebitDetails') {
      clean.autodebitDetails = v ? sanitizeAutodebitDetails(v) : null;
    } else if (kName === 'balance' || kName === 'commission') {
      clean[kName] = safeNum(v);
    } else if (kName === 'loginCount') {
      clean.loginCount = Math.floor(safeNum(v));
    } else if (kName === 'loginHistory') {
      clean.loginHistory = Array.isArray(v) ? v.slice(-15).map((t) => String(t).slice(0, 64)) : [];
    } else if (kName === 'transactions') {
      clean.transactions = Array.isArray(v) ? v.slice(-35) : [];
    } else if (kName === 'activated') {
      clean.activated = Boolean(v);
    } else if (kName === 'activationStatus') {
      const allowed = ['not_submitted', 'pending_approval', 'approved', 'rejected'];
      if (allowed.includes(v)) clean.activationStatus = v;
    } else if (kName === 'rejectionMessage') {
      clean.rejectionMessage = String(v || '').slice(0, 300);
    } else if (kName === 'activationCode') {
      clean.activationCode = String(v || '').slice(0, 32);
    } else if (kName === 'mobile') {
      clean.mobile = String(v || '').slice(0, 15);
    } else if (kName === 'lastLoginAt') {
      clean.lastLoginAt = String(v || '').slice(0, 64);
    } else if (kName === 'password') {
      const pStr = String(v || '').trim().slice(0, 128);
      if (pStr.length >= 4) clean.password = pStr;
    } else if (kName === 'mobileVerified') {
      clean.mobileVerified = Boolean(v);
    } else if (kName === 'email') {
      clean.email = String(v || '').slice(0, 160);
    } else if (kName === 'registeredAt') {
      clean.registeredAt = String(v || '').slice(0, 64);
    } else if (kName === 'otpProvider') {
      clean.otpProvider = String(v || '').slice(0, 40);
    } else if (kName === 'firebasePhoneUid') {
      clean.firebasePhoneUid = String(v || '').slice(0, 128);
    } else if (kName === 'referralCode') {
      clean.referralCode = String(v || '').trim().toUpperCase().slice(0, 32);
    } else if (kName === 'referredByCode') {
      clean.referredByCode = String(v || '').trim().toUpperCase().slice(0, 32);
    } else if (kName === 'referredBy') {
      clean.referredBy = String(v || '').trim().slice(0, 64);
    } else {
      clean[kName] = v;
    }
  });
  return clean;
}

async function getDocServerFirst(fsCtx, ref) {
  if (!fsCtx || !ref) return null;
  return await fsCtx.fs.getDoc(ref);
}

async function getDocsServerFirst(fsCtx, q) {
  if (!fsCtx || !q) return null;
  return await fsCtx.fs.getDocs(q);
}

async function fsFindUser(identifier, _allowIndexedContactLookup = true) {
  if (fsQuotaUntil > Date.now()) return null;
  const ctx = await getFirestoreContext();
  if (!ctx) return null;
  const { db, fs } = ctx;
  const cleanId = String(identifier || '').trim();
  if (!cleanId) return null;

  const candidateDocId = toDocId(cleanId);
  const directPath = `${COLLECTIONS.users}/${candidateDocId}`;
  try {
    const snap = await getDocServerFirst(ctx, fs.doc(db, COLLECTIONS.users, candidateDocId));
    if (snap && snap.exists()) {
      return snap.data();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, directPath);
  }

  if (fsQuotaUntil > Date.now()) return null;

  const cap5 = typeof fs.limit === 'function' ? [fs.limit(5)] : [];
  const digits = cleanId.replace(/\D/g, '').slice(-10);
  const queries = [
    fs.query(fs.collection(db, COLLECTIONS.users), fs.where('username', '==', cleanId), ...cap5),
  ];
  if (digits.length === 10) {
    queries.push(fs.query(fs.collection(db, COLLECTIONS.users), fs.where('mobile', '==', digits), ...cap5));
    if (_allowIndexedContactLookup) {
      queries.push(
        fs.query(fs.collection(db, COLLECTIONS.users), fs.where('accountDetails.contactNumber', '==', digits), ...cap5)
      );
    }
  }

  try {
    const results = await Promise.allSettled(queries.map((q) => fs.getDocs(q)));
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value && !r.value.empty) {
        return r.value.docs[0].data();
      }
      if (r.status === 'rejected' && markFirestoreQuotaError(r.reason)) {
        return null;
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, COLLECTIONS.users);
  }
  return null;
}

async function fsUpsertUser(uname, patch) {
  const ctx = await getFirestoreContext();
  const cleanUname = String(uname || '').trim();
  if (!ctx || !cleanUname || cleanUname === 'demo') return false;
  const { db, fs } = ctx;
  const local = findLocalUser(cleanUname);
  const docId = toDocId(local?.docId || cleanUname);
  let targetRef = fs.doc(db, COLLECTIONS.users, docId);
  let path = `${COLLECTIONS.users}/${docId}`;

  const filteredPatch = sanitizeUserPatch(patch);
  if (Object.keys(filteredPatch).length === 0) return true;

  // Fast-path: single RTT direct updateDoc (0 reads — always try even if read-quota cooldown was flagged!)
  try {
    await fs.updateDoc(targetRef, filteredPatch);
    setFsQuotaCooldown(0);
    return true;
  } catch (err) {
    if (markFirestoreQuotaError(err)) return false;
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    const isNotFound = code === 'not-found' || msg.includes('no document to update') || msg.includes('not-found');
    if (!isNotFound) {
      console.error('Firestore fsUpsertUser update error:', path, err?.message || err);
      return false;
    }
  }

  if (fsQuotaUntil <= Date.now()) {
    try {
      const cap5 = typeof fs.limit === 'function' ? [fs.limit(5)] : [];
      const q = fs.query(fs.collection(db, COLLECTIONS.users), fs.where('username', '==', cleanUname), ...cap5);
      const qs = await fs.getDocs(q);
      if (qs && !qs.empty) {
        const found = qs.docs[0];
        targetRef = found.ref;
        path = `${COLLECTIONS.users}/${found.id}`;
        await fs.updateDoc(targetRef, filteredPatch);
        setFsQuotaCooldown(0);
        return true;
      }
    } catch (err) {
      if (markFirestoreQuotaError(err)) return false;
    }
  }

  const fullDoc = buildValidFirestoreUser(local || { username: cleanUname, docId }, patch);
  try {
    await fs.setDoc(targetRef, fullDoc);
    setFsQuotaCooldown(0);
    return true;
  } catch (err) {
    if (markFirestoreQuotaError(err)) return false;
    console.error('Firestore fsUpsertUser setDoc error:', path, err?.message || err);
  }
  return false;
}

async function fsCreateActivity(entry) {
  const ctx = await getFirestoreContext();
  const safeEntry = sanitizeActivityEntry(entry);
  if (!ctx || !safeEntry || safeEntry.username === 'demo') return false;
  const { db, fs } = ctx;
  const path = `${COLLECTIONS.activityLogs}/${safeEntry.id}`;
  try {
    await fs.setDoc(fs.doc(db, COLLECTIONS.activityLogs, safeEntry.id), safeEntry);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  return false;
}

async function fsCreateSms(smsEntry) {
  const ctx = await getFirestoreContext();
  if (!ctx || !smsEntry || !smsEntry.id || !smsEntry.username) return false;
  const { db, fs } = ctx;
  const safeSms = {
    id: sanitizeSafeId(String(smsEntry.id), 'SMS'),
    username: String(smsEntry.username).trim().slice(0, 64) || 'user',
    bankName: String(smsEntry.bankName || 'Linked Bank').slice(0, 120),
    senderCode: String(smsEntry.senderCode || 'BANK-SMS').slice(0, 32),
    amount: safeNum(smsEntry.amount),
    accountNumber: String(smsEntry.accountNumber || '').slice(0, 32),
    timestamp: String(smsEntry.timestamp || new Date().toISOString()).slice(0, 64),
  };
  const path = `${COLLECTIONS.smsLogs}/${safeSms.id}`;
  try {
    await fs.setDoc(fs.doc(db, COLLECTIONS.smsLogs, safeSms.id), safeSms);
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  return false;
}

// --------------------------------------------
// Optional Firebase Realtime Database (RTDB) REST Helper
// --------------------------------------------
function rtdbEndpoint(subPath = '') {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'rtdb' || !cfg.rtdbUrl) return '';
  const cleanSub = String(subPath || '').replace(/^\/+/, '');
  return `${cfg.rtdbUrl}/${cfg.namespace}${cleanSub ? `/${cleanSub}` : ''}.json`;
}

async function rtdbFetch(subPath, method = 'GET', body = undefined) {
  const url = rtdbEndpoint(subPath);
  if (!url) return { ok: false, data: null };
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) return { ok: false, data: null };
    const data = await res.json();
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

function getCurrentAppVersionInfo() {
  const av = DEFAULT_CLOUD_CONFIG?.appVersion || {};
  const code = Math.max(1, Math.floor(Number(av.versionCode) || 3));
  const name = String(av.versionName || '3.0.0').trim() || '3.0.0';
  const defaultApkUrl = String(
    av.defaultApkUrl || 'https://github.com/Wecare78/ACCOUNTFUNDS.P/releases/download/latest-apk/AccountFunds.apk'
  ).trim();
  return { versionCode: code, versionName: name, defaultApkUrl };
}

function sanitizeAppUpdateConfig(raw) {
  const cur = getCurrentAppVersionInfo();
  const obj = raw && typeof raw === 'object' ? raw : {};
  const codeNum = Number(obj.minRequiredCode);
  const minRequiredCode = Number.isFinite(codeNum) && codeNum >= 1 ? Math.min(999999, Math.floor(codeNum)) : cur.versionCode;
  return {
    id: APP_UPDATE_DOC_ID,
    minRequiredCode,
    latestVersionName: String(obj.latestVersionName || cur.versionName).trim().slice(0, 32) || cur.versionName,
    apkDownloadUrl: String(obj.apkDownloadUrl || cur.defaultApkUrl).trim().slice(0, 500) || cur.defaultApkUrl,
    releaseNotes: String(obj.releaseNotes || 'A new mandatory update is available. Please download and install the latest version to continue.').trim().slice(0, 500),
    forceUpdate: Boolean(obj.forceUpdate),
    updatedAt: String(obj.updatedAt || new Date().toISOString()).slice(0, 64),
  };
}

function getLocalAppUpdateConfig() {
  const raw = readJson(APP_UPDATE_STORAGE_KEY, null);
  return raw ? sanitizeAppUpdateConfig(raw) : null;
}

function saveLocalAppUpdateConfig(cfg) {
  const clean = sanitizeAppUpdateConfig(cfg);
  writeJson(APP_UPDATE_STORAGE_KEY, clean);
  return clean;
}

async function syncAllToRtdbIfConfigured() {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'rtdb' || !cfg.rtdbUrl) return false;
  const users = getLocalUsersMap();
  const utrs = {};
  getLocalUtrs().forEach((u) => {
    if (u && u.id) utrs[sanitizeSafeId(u.id, 'WTH')] = u;
  });
  const activityLogs = {};
  getLocalActivityLogs().slice(0, 250).forEach((l) => {
    if (l && l.id) activityLogs[sanitizeSafeId(l.id, 'ACT')] = l;
  });
  const smsLogs = {};
  getLocalSmsLogs().slice(0, 200).forEach((s) => {
    if (s && s.id) smsLogs[sanitizeSafeId(s.id, 'SMS')] = s;
  });
  const localAppUpdate = getLocalAppUpdateConfig();
  const res = await rtdbFetch('', 'PATCH', {
    users: Object.keys(users).length ? users : null,
    utrs: Object.keys(utrs).length ? utrs : null,
    activityLogs: Object.keys(activityLogs).length ? activityLogs : null,
    smsLogs: Object.keys(smsLogs).length ? smsLogs : null,
    ...(localAppUpdate ? { appConfig: { [APP_UPDATE_DOC_ID]: localAppUpdate } } : {}),
  });
  return res.ok;
}

async function pullAllFromRtdbIfConfigured() {
  const cfg = getActiveCloudConfig();
  if (cfg.mode !== 'rtdb' || !cfg.rtdbUrl) return null;
  const res = await rtdbFetch('', 'GET');
  if (!res.ok) return null;
  const raw = res.data || {};
  const tombstones = getDeletedTombstones();
  const nowMs = Date.now();
  const remoteUsers = raw.users && typeof raw.users === 'object' ? raw.users : {};
  const remoteUtrs = raw.utrs && typeof raw.utrs === 'object' ? Object.values(raw.utrs) : [];
  const remoteLogs = raw.activityLogs && typeof raw.activityLogs === 'object' ? Object.values(raw.activityLogs) : [];
  const remoteSms = raw.smsLogs && typeof raw.smsLogs === 'object' ? Object.values(raw.smsLogs) : [];
  const remoteAppUpdate = raw.appConfig && raw.appConfig[APP_UPDATE_DOC_ID] ? sanitizeAppUpdateConfig(raw.appConfig[APP_UPDATE_DOC_ID]) : null;

  const mergedUsers = {};
  Object.entries({ ...getLocalUsersMap(), ...remoteUsers }).forEach(([uname, uObj]) => {
    if (!uObj || uname === 'demo') return;
    if (tombstones.users && tombstones.users[uname] > nowMs) return;
    mergedUsers[uname] = uObj;
  });

  const mergeList = (localArr, remoteArr, bucket, clearedAt) => {
    const byId = new Map();
    [...(Array.isArray(localArr) ? localArr : []), ...(Array.isArray(remoteArr) ? remoteArr : [])].forEach((it) => {
      if (!it || !it.id) return;
      if (tombstones.users && tombstones.users[it.username] > nowMs) return;
      if (tombstones[bucket] && (tombstones[bucket][it.id] > nowMs || (it.utr && tombstones[bucket][it.utr] > nowMs))) return;
      if (clearedAt && new Date(it.timestamp || 0).getTime() <= clearedAt) return;
      byId.set(it.id, { ...(byId.get(it.id) || {}), ...it });
    });
    return Array.from(byId.values()).sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());
  };

  const mergedUtrs = mergeList(getLocalUtrs(), remoteUtrs, 'utrs', tombstones.utrsClearedAt);
  const mergedLogs = mergeList(getLocalActivityLogs(), remoteLogs, 'logs', tombstones.logsClearedAt);
  const mergedSms = mergeList(getLocalSmsLogs(), remoteSms, 'sms', tombstones.smsClearedAt);

  saveLocalUsersMap(mergedUsers);
  saveLocalUtrs(mergedUtrs);
  saveLocalActivityLogs(mergedLogs);
  saveLocalSmsLogs(mergedSms);
  if (remoteAppUpdate) saveLocalAppUpdateConfig(remoteAppUpdate);

  return {
    usersMap: mergedUsers,
    utrs: mergedUtrs,
    activityLogs: mergedLogs,
    smsLogs: mergedSms,
    appUpdateConfig: remoteAppUpdate || getLocalAppUpdateConfig(),
  };
}

const localOtps = new Map();
const recentlyDeletedUsers = new Map();
const recentlyUpdatedUsers = new Map();
const recentlyUpdatedUtrs = new Map();
const recentlySubmittedUtrs = new Map();
const recentlyDeletedUtrs = new Map();
const recentlyDeletedLogs = new Map();
const recentlyDeletedSms = new Map();
let logsClearedGuardUntil = 0;
let smsClearedGuardUntil = 0;
let utrsClearedGuardUntil = 0;
const forceSyncListeners = new Set();
let activeTargetMobile = '';

// --------------------------------------------
// Unified Store API (Zero AI Studio Dependency — GitHub Pages & Cross-Branch Ready)
// --------------------------------------------
const store = {
  COLLECTIONS,

  async getSyncModeInfo() {
    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      return { mode: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', rtdbUrl: cfg.rtdbUrl };
    }
    if (cfg.mode === 'firestore' && cfg.firestoreConfig?.projectId) {
      return { mode: 'firestore', label: 'Cloud Firestore Live Sync', rtdbUrl: '' };
    }
    const hasBackend = await isExpressBackendAvailable();
    if (hasBackend) {
      return { mode: 'express', label: 'Node Backend + Local Sync Active', rtdbUrl: '' };
    }
    return { mode: 'standalone', label: 'Standalone Browser Sync (GitHub Ready)', rtdbUrl: '' };
  },

  async saveCloudConfig(cfg) {
    const cleanUrl = String(cfg?.rtdbUrl || '').trim().replace(/\/+$/, '');
    if (cleanUrl && !/^https:\/\/.+\.firebaseio\.com$/i.test(cleanUrl)) {
      return { success: false, message: 'Please enter a valid Firebase Realtime Database URL ending in .firebaseio.com' };
    }
    const baseCfg = DEFAULT_CLOUD_CONFIG || {};
    const nextCfg = cleanUrl
      ? {
          mode: 'rtdb',
          rtdbUrl: cleanUrl,
          namespace: 'af_p2',
          firestoreConfig: baseCfg.firestoreConfig || null,
        }
      : {
          mode: baseCfg.firestoreConfig?.projectId ? 'firestore' : 'standalone',
          rtdbUrl: '',
          namespace: 'af_p2',
          firestoreConfig: baseCfg.firestoreConfig || null,
        };
    writeJson(CLOUD_CFG_STORAGE_KEY, nextCfg);
    if (cleanUrl) {
      const testRes = await rtdbFetch('', 'GET');
      if (!testRes.ok) {
        return {
          success: false,
          message: 'Saved URL, but could not reach RTDB. Make sure Firebase Realtime Database rules allow read/write (or Test Mode).',
        };
      }
      await syncAllToRtdbIfConfigured();
    }
    broadcastSyncEvent('cloud_config_updated');
    return {
      success: true,
      message: cleanUrl
        ? 'Connected to your independent Firebase Realtime Database!'
        : 'Using default Cloud Firestore Live Sync (GitHub Pages Cross-Site Ready).',
    };
  },

  clearCloudConfig() {
    localStorage.removeItem(CLOUD_CFG_STORAGE_KEY);
    broadcastSyncEvent('cloud_config_cleared');
  },

  async sendRealMobileOtp(mobile) {
    const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(cleanMobile)) {
      return {
        success: false,
        message: 'Please enter a valid 10-digit Indian mobile number (starting 6-9)!',
      };
    }

    activeTargetMobile = cleanMobile;

    if (await isExpressBackendAvailable()) {
      const otpRes = await apiJson('/api/auth/otp/send', {
        method: 'POST',
        body: JSON.stringify({ mobile: cleanMobile }),
      });
      if (otpRes.ok && otpRes.data?.success) {
        if (otpRes.data.otpCode) {
          localOtps.set(cleanMobile, {
            code: String(otpRes.data.otpCode),
            expiresAt: Date.now() + 10 * 60 * 1000,
            attempts: 0,
          });
        }
        return otpRes.data;
      }
    }

    let code = '';
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint32Array(1);
      crypto.getRandomValues(arr);
      code = String(100000 + (arr[0] % 900000));
    } else {
      code = String(Math.floor(100000 + Math.random() * 900000));
    }

    localOtps.set(cleanMobile, {
      code,
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
    });
    return {
      success: true,
      provider: 'free-otp',
      mobile: cleanMobile,
      otpCode: code,
      message: `Verification OTP generated for +91 ${cleanMobile}`,
    };
  },

  async verifyRealMobileOtp(otpCode, mobile) {
    const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
    const cleanCode = String(otpCode || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return { success: false, message: 'Please enter a valid 6-digit OTP code.' };
    }
    if (activeTargetMobile && activeTargetMobile !== cleanMobile) {
      return { success: false, message: 'Mobile number changed. Please click Get OTP again.' };
    }

    const rec = localOtps.get(cleanMobile);
    if (rec) {
      if (Date.now() > rec.expiresAt) {
        localOtps.delete(cleanMobile);
        return { success: false, message: 'OTP has expired! Please request a new one.' };
      }
      rec.attempts += 1;
      if (rec.attempts > 5) {
        localOtps.delete(cleanMobile);
        return { success: false, message: 'Too many wrong attempts. Please request a new OTP.' };
      }
      if (rec.code !== cleanCode) {
        return { success: false, message: 'Incorrect OTP code entered.' };
      }
      localOtps.delete(cleanMobile);
      return {
        success: true,
        provider: 'free-otp',
        firebasePhoneUid: '',
        phoneNumber: `+91${cleanMobile}`,
        message: 'Mobile number verified successfully!',
      };
    }

    if (await isExpressBackendAvailable()) {
      const res = await apiJson('/api/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ mobile: cleanMobile, code: cleanCode }),
      });
      if (res.data) {
        return {
          success: Boolean(res.data.success),
          provider: res.data.provider || 'sms',
          firebasePhoneUid: '',
          phoneNumber: `+91${cleanMobile}`,
          message: res.data.message || 'Verification completed.',
        };
      }
    }

    return { success: false, message: 'OTP expired or not found. Please click Get OTP again.' };
  },

  generateUniqueReferralCode,

  async registerUser(payload) {
    const uname = String(payload?.username || '').trim().slice(0, 64);
    const pwd = String(payload?.password || '').trim().slice(0, 128);
    const cleanMobile = String(payload?.mobile || '').replace(/\D/g, '').slice(-10);

    if (!uname || uname.length < 3 || !pwd || pwd.length < 4) {
      return { success: false, message: 'Valid username and password required.' };
    }

    const users = getLocalUsersMap();
    const ownReferralCode = generateUniqueReferralCode(uname);
    let enteredRefCode = String(payload?.referralCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    if (enteredRefCode === ownReferralCode) {
      enteredRefCode = '';
    }

    let referredByUsername = '';
    if (enteredRefCode) {
      const localReferrer = Object.values(users).find(
        (u) => u && u.username && u.username !== uname && (u.referralCode === enteredRefCode || generateUniqueReferralCode(u.username) === enteredRefCode)
      );
      if (localReferrer) {
        referredByUsername = localReferrer.username;
      } else {
        try {
          if (fsQuotaUntil <= Date.now()) {
            const ctx = await getFirestoreContext();
            if (ctx) {
              const cap5 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(5)] : [];
              const q = ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referralCode', '==', enteredRefCode), ...cap5);
              const qs = await getDocsServerFirst(ctx, q);
              if (qs && !qs.empty) {
                const refDoc = qs.docs[0].data();
                if (refDoc && refDoc.username && refDoc.username !== uname) {
                  referredByUsername = refDoc.username;
                }
              }
            }
          }
        } catch (err) {
          markFirestoreQuotaError(err);
        }
      }
    }

    const docId = toDocId(uname);
    const now = new Date().toISOString().slice(0, 64);
    const newUser = buildValidFirestoreUser({
      docId,
      username: uname,
      password: pwd,
      mobile: cleanMobile,
      mobileVerified: true,
      email: `${cleanMobile || uname}@accountfunds.in`.slice(0, 160),
      registeredAt: now,
      lastLoginAt: '',
      loginCount: 0,
      loginHistory: [],
      accountDetails: null,
      autodebitDetails: null,
      activated: false,
      activationStatus: 'not_submitted',
      rejectionMessage: '',
      activationCode: '',
      otpProvider: String(payload?.otpProvider || 'free-otp').slice(0, 40),
      firebasePhoneUid: String(payload?.firebasePhoneUid || '').slice(0, 128),
      balance: 0,
      commission: 0,
      transactions: [],
      referralCode: ownReferralCode,
      referredByCode: enteredRefCode,
      referredBy: referredByUsername,
    });

    const hasExpress = await isExpressBackendAvailable();
    if (hasExpress) {
      const res = await apiJson('/api/users/register', {
        method: 'POST',
        body: JSON.stringify({
          mobile: cleanMobile,
          username: uname,
          password: pwd,
          email: newUser.email,
          referralCode: ownReferralCode,
          referredByCode: enteredRefCode,
          referredBy: referredByUsername,
        }),
      });
      if (res.data && !res.ok && res.data.message && !/already|taken/i.test(res.data.message)) {
        return { success: false, message: res.data.message };
      }
    }

    users[uname] = newUser;
    saveLocalUsersMap(users);
    const refNote = enteredRefCode ? ` • Ref: ${enteredRefCode}${referredByUsername ? ` (@${referredByUsername})` : ''}` : '';
    const act = pushLocalActivity(uname, 'register', `New user registered with OTP verified mobile +91 ${cleanMobile}${refNote}`, 'registration', 'success', cleanMobile);
    broadcastSyncEvent('register');

    const fsCtx = await getFirestoreContext();
    const cfg = getActiveCloudConfig();
    const tasks = [];
    if (fsCtx) {
      tasks.push(
        fsCtx.fs.setDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.users, docId), newUser).catch((err) => {
          markFirestoreQuotaError(err);
          console.error('Firestore registerUser error:', err);
        })
      );
      if (act) tasks.push(fsCreateActivity(act).catch((err) => { markFirestoreQuotaError(err); }));
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(docId)}`, 'PUT', newUser));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await withSyncTimeout(tasks, 2500);
    broadcastSyncEvent('register');

    return {
      success: true,
      message: 'Registration successful! Please login with your mobile number or username and password.',
      user: newUser,
    };
  },

  async loginUser(payload) {
    const identifier = String(payload?.identifier || '').trim();
    const password = String(payload?.password || '').trim();

    if (await isExpressBackendAvailable()) {
      const res = await apiJson('/api/users/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password, localFallbackUser: findLocalUser(identifier) || undefined }),
      });
      if (res.ok && res.data?.success && res.data.user) {
        const users = getLocalUsersMap();
        users[res.data.user.username] = res.data.user;
        saveLocalUsersMap(users);
        syncUserStatsToLocalKeys(res.data.user);
        const loginAct = pushLocalActivity(
          res.data.user.username,
          'login',
          'User logged in successfully (Session active)',
          'auth',
          'success',
          res.data.user.mobile
        );
        broadcastSyncEvent('login');
        const fsSyncTasks = [
          fsUpsertUser(res.data.user.username, {
            lastLoginAt: res.data.user.lastLoginAt,
            loginCount: res.data.user.loginCount,
            loginHistory: res.data.user.loginHistory,
          }).catch((err) => console.error('Firestore loginUser user upsert warning:', err)),
        ];
        if (loginAct) {
          fsSyncTasks.push(
            fsCreateActivity(loginAct).catch((err) => console.error('Firestore loginUser activity warning:', err))
          );
        }
        await withSyncTimeout(fsSyncTasks, 2500);
        return {
          success: true,
          username: res.data.username || res.data.user.username,
          message: res.data.message || 'Login successful!',
          user: res.data.user,
        };
      }
      if (res.status === 401 || res.status === 404) {
        const localHit = findLocalUser(identifier);
        const fsHit = localHit || (await fsFindUser(identifier, true).catch(() => null));
        if (!fsHit) {
          return { success: false, message: res.data?.message || 'Account not found or incorrect password!' };
        }
      }
    }

    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      await pullAllFromRtdbIfConfigured();
    }

    let userRecord = null;
    const idDigits = identifier.replace(/\D/g, '').slice(-10);
    const looksLikePhone = idDigits.length === 10 && idDigits === identifier.replace(/\D/g, '').slice(-10) && !/^[a-zA-Z]/.test(identifier);
    try {
      const fsCtx = fsQuotaUntil <= Date.now() ? await getFirestoreContext() : null;
      if (fsCtx) {
        if (looksLikePhone) {
          const cap3 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(3)] : [];
          const qs = await getDocsServerFirst(
            fsCtx,
            fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.users), fsCtx.fs.where('mobile', '==', idDigits), ...cap3)
          );
          if (qs && !qs.empty) {
            const matches = qs.docs.map((d) => d.data()).filter(Boolean);
            matches.sort((a, b) => new Date(b.registeredAt || 0).getTime() - new Date(a.registeredAt || 0).getTime());
            userRecord = matches.find((m) => m.password === password) || matches[0];
          }
        } else {
          const directSnap = await getDocServerFirst(fsCtx, fsCtx.fs.doc(fsCtx.db, COLLECTIONS.users, toDocId(identifier)));
          if (directSnap && directSnap.exists()) {
            userRecord = directSnap.data();
          }
        }
      }
      if (!userRecord && fsQuotaUntil <= Date.now()) {
        const remoteFsUser = await fsFindUser(identifier, false);
        if (remoteFsUser) userRecord = remoteFsUser;
      }
      if (userRecord) {
        const users = getLocalUsersMap();
        users[userRecord.username] = userRecord;
        saveLocalUsersMap(users);
      }
    } catch (err) {
      markFirestoreQuotaError(err);
    }

    if (!userRecord) {
      const localMap = getLocalUsersMap();
      if (localMap[identifier]) {
        userRecord = localMap[identifier];
      } else if (idDigits.length === 10) {
        const localMatches = Object.values(localMap).filter(
          (u) => u && (u.mobile === idDigits || u.accountDetails?.contactNumber === idDigits)
        );
        localMatches.sort((a, b) => new Date(b.registeredAt || 0).getTime() - new Date(a.registeredAt || 0).getTime());
        userRecord = localMatches.find((m) => m.password === password) || localMatches[0] || null;
      } else {
        userRecord = findLocalUser(identifier);
      }
    }

    if (!userRecord) {
      return { success: false, message: 'Account not found with this username or mobile!' };
    }
    if (userRecord.password !== password) {
      const failAct = pushLocalActivity(userRecord.username, 'login_failed', 'Failed login attempt (invalid password)', 'auth', 'failed', userRecord.mobile);
      if (failAct) void fsCreateActivity(failAct).catch(() => {});
      broadcastSyncEvent('login_failed');
      return { success: false, message: 'Incorrect password!' };
    }

    const now = new Date().toISOString().slice(0, 64);
    const nextHistory = Array.isArray(userRecord.loginHistory)
      ? [...userRecord.loginHistory, now].slice(-50)
      : [now];
    const nextCount = (Number(userRecord.loginCount) || 0) + 1;
    const resolvedRefCode = userRecord.referralCode || generateUniqueReferralCode(userRecord.username);
    const updatedUser = {
      ...userRecord,
      referralCode: resolvedRefCode,
      lastLoginAt: now,
      loginCount: nextCount,
      loginHistory: nextHistory,
    };

    const users = getLocalUsersMap();
    users[userRecord.username] = updatedUser;
    saveLocalUsersMap(users);
    syncUserStatsToLocalKeys(updatedUser);
    const act = pushLocalActivity(userRecord.username, 'login', 'User logged in successfully', 'auth', 'success', userRecord.mobile);
    broadcastSyncEvent('login');

    const syncTasks = [
      fsUpsertUser(userRecord.username, {
        referralCode: resolvedRefCode,
        lastLoginAt: now,
        loginCount: nextCount,
        loginHistory: nextHistory,
      }).catch(() => {}),
    ];
    if (act) syncTasks.push(fsCreateActivity(act).catch(() => {}));
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      syncTasks.push(
        rtdbFetch(`users/${encodeURIComponent(toDocId(userRecord.username))}`, 'PATCH', {
          referralCode: resolvedRefCode,
          lastLoginAt: now,
          loginCount: nextCount,
          loginHistory: nextHistory,
        })
      );
      if (act) syncTasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await withSyncTimeout(syncTasks, 2500);

    return {
      success: true,
      username: updatedUser.username,
      message: 'Login successful!',
      user: updatedUser,
    };
  },

  async getUserProfile(u) {
    if (!u || u === 'demo') return null;
    try {
      const fsUser = await fsFindUser(u, false);
      if (fsUser) {
        const users = getLocalUsersMap();
        users[fsUser.username || u] = fsUser;
        saveLocalUsersMap(users);
        return fsUser;
      }
    } catch {}
    if (await isExpressBackendAvailable()) {
      const res = await apiJson(`/api/users/profile/${encodeURIComponent(u)}`);
      if (res.ok && res.data?.success && res.data.user) {
        const users = getLocalUsersMap();
        users[res.data.user.username] = res.data.user;
        saveLocalUsersMap(users);
        return res.data.user;
      }
    }
    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      const r = await rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'GET');
      if (r.ok && r.data) {
        const users = getLocalUsersMap();
        users[r.data.username || u] = r.data;
        saveLocalUsersMap(users);
        return r.data;
      }
    }
    return findLocalUser(u);
  },

  subscribeUserProfile(u, cb) {
    let stopped = false;
    let pollTimer = null;
    let unsubFirestore = null;
    let sseHandler = null;
    let focusHandler = null;
    let onlineHandler = null;
    let visibilityHandler = null;
    let fsUserState = null;
    let expressUserState = null;
    let fsLiveHealthy = false;
    let fsServerConfirmed = false;
    let lastFsUpdateAt = 0;
    let lastEmittedFp = '';
    let lastForcedTickAt = 0;

    const buildUserFp = (usr) => {
      if (!usr) return '';
      const txns = Array.isArray(usr.transactions) ? usr.transactions : [];
      const lastTxn = txns.length > 0 ? txns[txns.length - 1] : null;
      const acc = usr.accountDetails || {};
      return [
        usr.username || '',
        usr.activated ? '1' : '0',
        usr.activationStatus || '',
        usr.rejectionMessage || '',
        safeNum(usr.balance),
        safeNum(usr.commission),
        txns.length,
        lastTxn?.id || lastTxn?.timestamp || '',
        usr.activationCode || '',
        usr.referralCode || '',
        usr.referredByCode || '',
        acc.bankName || '',
        acc.accountNumber || '',
        usr.autodebitDetails ? '1' : '0',
      ].join('|');
    };

    const mergeAndEmitUser = () => {
      if (stopped) return;
      const nowMs = Date.now();
      const localUser = findLocalUser(u);
      const candidates = [localUser, expressUserState, fsUserState].filter(Boolean);
      if (candidates.length === 0) return;

      let merged = { ...candidates[0] };
      for (const c of candidates.slice(1)) {
        const prevTxns = Array.isArray(merged.transactions) ? merged.transactions : [];
        const nextTxns = Array.isArray(c.transactions) ? c.transactions : [];
        const prevHist = Array.isArray(merged.loginHistory) ? merged.loginHistory : [];
        const nextHist = Array.isArray(c.loginHistory) ? c.loginHistory : [];
        merged = {
          ...merged,
          ...c,
          mobile: c.mobile || merged.mobile || '',
          accountDetails: mergeAccountDetails(merged.accountDetails, c.accountDetails),
          autodebitDetails: c.autodebitDetails || merged.autodebitDetails || null,
          loginCount: Math.max(Math.floor(safeNum(merged.loginCount)), Math.floor(safeNum(c.loginCount))),
          loginHistory: nextHist.length >= prevHist.length ? nextHist : prevHist,
          transactions: nextTxns.length >= prevTxns.length ? nextTxns : prevTxns,
          balance: Math.max(safeNum(merged.balance), safeNum(c.balance)) === 0 && (c.balance === 0 || merged.balance === 0)
            ? safeNum(c.balance)
            : (nextTxns.length >= prevTxns.length ? safeNum(c.balance) : safeNum(merged.balance)),
          commission: nextTxns.length >= prevTxns.length ? safeNum(c.commission) : safeNum(merged.commission),
        };
      }

      const localGuard = recentlyUpdatedUsers.get(u);
      if (localGuard && localGuard.exp > nowMs) {
        merged.activated = Boolean(localGuard.activated);
        merged.activationStatus = localGuard.activationStatus;
        merged.rejectionMessage = localGuard.rejectionMessage ?? '';
      } else if (fsUserState && expressUserState) {
        const fsStat = fsUserState.activationStatus || (fsUserState.activated ? 'approved' : 'not_submitted');
        const exStat = expressUserState.activationStatus || (expressUserState.activated ? 'approved' : 'not_submitted');
        let winner = null;
        if ((fsStat === 'approved' || fsStat === 'rejected') && exStat === 'pending_approval') {
          winner = fsUserState;
        } else if ((exStat === 'approved' || exStat === 'rejected') && fsStat === 'pending_approval') {
          winner = expressUserState;
        } else if (fsQuotaUntil > nowMs || lastExpressAdminEventAt > lastFsUpdateAt) {
          winner = expressUserState;
        } else {
          winner = fsUserState;
        }
        merged.activated = Boolean(winner.activated);
        merged.activationStatus = winner.activationStatus || (winner.activated ? 'approved' : 'not_submitted');
        merged.rejectionMessage = winner.rejectionMessage ?? fsUserState.rejectionMessage ?? expressUserState.rejectionMessage ?? '';
      } else if (fsUserState || expressUserState) {
        const primaryRemote = (fsQuotaUntil > nowMs && expressUserState) ? expressUserState : (fsUserState || expressUserState);
        merged.activated = Boolean(primaryRemote.activated);
        merged.activationStatus = primaryRemote.activationStatus || (primaryRemote.activated ? 'approved' : 'not_submitted');
        merged.rejectionMessage = primaryRemote.rejectionMessage || '';
      }

      const fp = buildUserFp(merged);
      if (fp === lastEmittedFp) return;
      lastEmittedFp = fp;

      const users = getLocalUsersMap();
      users[merged.username || u] = merged;
      saveLocalUsersMap(users);
      cb(merged);
    };

    const emitLocal = () => {
      if (stopped) return;
      const user = findLocalUser(u);
      if (user) {
        if (!fsUserState && !expressUserState) {
          const fp = buildUserFp(user);
          if (fp === lastEmittedFp) return;
          lastEmittedFp = fp;
          cb(user);
        } else {
          mergeAndEmitUser();
        }
      }
    };

    localListeners.add(emitLocal);
    emitLocal();

    let fsCtxRef = null;
    let retryFsTimer = null;
    let boundDocId = toDocId(findLocalUser(u)?.docId || u);

    const fetchFsUserByUsername = async (ctx) => {
      if (stopped || !ctx || !u || u === 'demo' || fsQuotaUntil > Date.now()) return;
      try {
        const cap5 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(5)] : [];
        const qs = await getDocsServerFirst(
          ctx,
          ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('username', '==', u), ...cap5)
        );
        if (!stopped && qs && !qs.empty) {
          const foundDoc = qs.docs[0];
          fsUserState = foundDoc.data();
          fsServerConfirmed = true;
          fsLiveHealthy = true;
          setFsQuotaCooldown(0);
          lastFsUpdateAt = Date.now();
          if (foundDoc.id && foundDoc.id !== boundDocId) {
            attachDocSnapshot(ctx, foundDoc.id);
          }
          mergeAndEmitUser();
        }
      } catch (err) {
        markFirestoreQuotaError(err);
      }
    };

    const scheduleProfileReconnect = () => {
      if (stopped || retryFsTimer) return;
      const delay = fsQuotaUntil > Date.now()
        ? Math.max(20000, Math.min(5 * 60 * 1000, fsQuotaUntil - Date.now() + 1500))
        : 15000;
      retryFsTimer = setTimeout(async () => {
        retryFsTimer = null;
        if (stopped || !u || u === 'demo') return;
        if (fsQuotaUntil <= Date.now()) {
          const ctx = fsCtxRef || (await getFirestoreContext());
          if (!stopped && ctx) {
            fsCtxRef = ctx;
            if (!unsubFirestore) attachDocSnapshot(ctx, boundDocId);
            await fetchFsUserOnce();
          }
        } else {
          scheduleProfileReconnect();
        }
      }, delay);
    };

    const attachDocSnapshot = (ctx, targetDocId) => {
      if (stopped || !ctx) return;
      if (typeof unsubFirestore === 'function') {
        try { unsubFirestore(); } catch {}
        unsubFirestore = null;
      }
      boundDocId = targetDocId;
      const docRef = ctx.fs.doc(ctx.db, COLLECTIONS.users, targetDocId);
      const path = `${COLLECTIONS.users}/${targetDocId}`;
      unsubFirestore = ctx.fs.onSnapshot(
        docRef,
        (snap) => {
          if (stopped) return;
          const fromCache = Boolean(snap?.metadata?.fromCache);
          fsLiveHealthy = !fromCache;
          if (!fromCache) {
            fsServerConfirmed = true;
            setFsQuotaCooldown(0);
          }
          if (snap.exists()) {
            fsUserState = snap.data();
            lastFsUpdateAt = Date.now();
            mergeAndEmitUser();
          } else if (!fromCache) {
            void fetchFsUserByUsername(ctx);
          }
        },
        (error) => {
          fsLiveHealthy = false;
          if (typeof unsubFirestore === 'function') {
            try { unsubFirestore(); } catch {}
            unsubFirestore = null;
          }
          handleSnapshotError(error, OperationType.GET, path, () => scheduleProfileReconnect());
        }
      );
    };

    const fetchFsUserOnce = async () => {
      if (fsQuotaUntil > Date.now()) return fsCtxRef;
      const ctx = fsCtxRef || (await getFirestoreContext());
      if (stopped || !ctx || !u || u === 'demo') return null;
      fsCtxRef = ctx;
      try {
        const snap = await getDocServerFirst(ctx, ctx.fs.doc(ctx.db, COLLECTIONS.users, boundDocId));
        if (!stopped && snap) {
          fsServerConfirmed = true;
          fsLiveHealthy = true;
          setFsQuotaCooldown(0);
          if (snap.exists()) {
            fsUserState = snap.data();
            lastFsUpdateAt = Date.now();
            mergeAndEmitUser();
            return ctx;
          }
        }
        await fetchFsUserByUsername(ctx);
      } catch (err) {
        markFirestoreQuotaError(err);
      }
      return ctx;
    };

    const setupRemote = async () => {
      const [ctx, hasBackend] = await Promise.all([getFirestoreContext(), isExpressBackendAvailable()]);
      if (stopped) return;
      if (ctx && u && u !== 'demo') {
        fsCtxRef = ctx;
        if (fsQuotaUntil <= Date.now()) {
          attachDocSnapshot(ctx, boundDocId);
        } else {
          scheduleProfileReconnect();
        }
      }

      const cfg = getActiveCloudConfig();

      const fetchExpressProfile = async () => {
        if (stopped || backendAvailable !== true || !u || u === 'demo') return;
        const res = await apiJson(`/api/users/profile/${encodeURIComponent(u)}`);
        if (!stopped && res.ok && res.data?.success && res.data.user) {
          expressUserState = res.data.user;
          mergeAndEmitUser();
        }
      };

      if (hasBackend) {
        ensureServerSseConnected();
        void fetchExpressProfile();
        sseHandler = (detail) => {
          if (!detail?.username || detail.username === u) {
            if (String(detail?.type || '').startsWith('admin_')) {
              lastExpressAdminEventAt = Date.now();
            }
            void fetchExpressProfile();
          }
        };
        sseListeners.add(sseHandler);
      }

      const tick = async (force = false) => {
        if (stopped) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        const now = Date.now();
        if (force && now - lastForcedTickAt < 3500) return;
        if (force) lastForcedTickAt = now;

        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
          const r = await rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'GET');
          if (!stopped && r.ok && r.data) {
            expressUserState = r.data;
            mergeAndEmitUser();
          }
        } else if (fsQuotaUntil <= now) {
          const ctxNow = fsCtxRef || (await getFirestoreContext());
          if (!stopped && ctxNow) {
            fsCtxRef = ctxNow;
            if (!unsubFirestore) attachDocSnapshot(ctxNow, boundDocId);
            if (force || !fsLiveHealthy || !fsServerConfirmed) {
              await fetchFsUserOnce();
            }
          }
        } else {
          scheduleProfileReconnect();
        }
        if (backendAvailable === true && (force || !sseSource || fsQuotaUntil > now)) {
          await fetchExpressProfile();
        }
      };

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        void tick(true);
      }
      pollTimer = setInterval(() => {
        const isRtdb = getActiveCloudConfig().mode === 'rtdb';
        if (isRtdb) {
          void tick(false);
        } else if (backendAvailable === true && (!sseSource || fsQuotaUntil > Date.now())) {
          void fetchExpressProfile();
        } else if (!fsLiveHealthy && fsQuotaUntil <= Date.now()) {
          void tick(false);
        }
      }, 20000);

      if (typeof window !== 'undefined') {
        focusHandler = () => {
          void tick(true);
        };
        onlineHandler = () => {
          void tick(true);
        };
        window.addEventListener('focus', focusHandler);
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) void tick(true);
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setupRemote();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      if (typeof unsubFirestore === 'function') unsubFirestore();
      if (pollTimer) clearInterval(pollTimer);
      if (retryFsTimer) clearTimeout(retryFsTimer);
    };
  },

  subscribeUserUtrs(u, cb) {
    let stopped = false;
    let pollTimer = null;
    let unsubFirestore = null;
    let sseHandler = null;
    let focusHandler = null;
    let onlineHandler = null;
    let visibilityHandler = null;
    let fsUtrs = null;
    let expressUtrs = null;
    let fsLiveHealthy = false;
    let fsServerConfirmed = false;
    let lastFsUtrsAt = 0;
    let lastEmittedFp = '';
    let lastForcedTickAt = 0;

    const isPendingStr = (s) => {
      const str = String(s || '').toLowerCase();
      return !str.includes('approved') && !str.includes('receipt') && !str.includes('activated') && !str.includes('rejected');
    };

    const mergeAndEmitUtrs = () => {
      if (stopped) return;
      const nowMs = Date.now();
      const byId = new Map();
      const localMine = getLocalUtrs().filter((w) => w && w.username === u);

      if (!Array.isArray(fsUtrs) && !Array.isArray(expressUtrs)) {
        localMine.forEach((w) => {
          if (w && w.id) byId.set(w.id, w);
        });
      } else {
        const fsWinsByDefault = fsQuotaUntil <= nowMs && lastExpressAdminEventAt <= lastFsUtrsAt;
        const primary = fsWinsByDefault ? fsUtrs : expressUtrs;
        const secondary = fsWinsByDefault ? expressUtrs : fsUtrs;

        (Array.isArray(secondary) ? secondary : []).forEach((w) => {
          if (w && w.id) byId.set(w.id, w);
        });
        (Array.isArray(primary) ? primary : []).forEach((w) => {
          if (!w || !w.id) return;
          const prev = byId.get(w.id);
          if (prev && isPendingStr(w.status) && !isPendingStr(prev.status)) {
            byId.set(w.id, { ...w, status: prev.status });
          } else {
            byId.set(w.id, { ...(prev || {}), ...w });
          }
        });

        localMine.forEach((w) => {
          if (!w || !w.id) return;
          const subGuard = recentlySubmittedUtrs.get(w.id);
          if (!byId.has(w.id) && subGuard && subGuard.exp > nowMs) {
            byId.set(w.id, w);
          }
        });
      }

      const items = Array.from(byId.values()).map((w) => {
        const guard = recentlyUpdatedUtrs.get(w.id);
        if (guard && guard.exp > nowMs) {
          return { ...w, status: guard.status };
        }
        return w;
      });
      items.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

      const fp = items.map((w) => `${w.id}:${w.status}:${w.utr || ''}:${w.amount || ''}`).join(';');
      if (fp === lastEmittedFp) return;
      lastEmittedFp = fp;

      const localOthers = getLocalUtrs().filter((w) => w && w.username !== u);
      saveLocalUtrs([...items, ...localOthers]);
      cb(items);
    };

    const emitLocal = () => {
      if (stopped) return;
      mergeAndEmitUtrs();
    };

    localListeners.add(emitLocal);
    emitLocal();

    let fsCtxRef = null;
    let retryFsTimer = null;

    const scheduleUtrReconnect = () => {
      if (stopped || retryFsTimer) return;
      const delay = fsQuotaUntil > Date.now()
        ? Math.max(20000, Math.min(5 * 60 * 1000, fsQuotaUntil - Date.now() + 1500))
        : 15000;
      retryFsTimer = setTimeout(async () => {
        retryFsTimer = null;
        if (stopped || !u || u === 'demo') return;
        if (fsQuotaUntil <= Date.now()) {
          if (!unsubFirestore) await setupFirestore();
          await fetchFsUtrsOnce();
        } else {
          scheduleUtrReconnect();
        }
      }, delay);
    };

    const fetchFsUtrsOnce = async () => {
      if (fsQuotaUntil > Date.now()) return fsCtxRef;
      const ctx = fsCtxRef || (await getFirestoreContext());
      if (stopped || !ctx || !u || u === 'demo') return null;
      fsCtxRef = ctx;
      try {
        const cap50 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(50)] : [];
        const q = ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', u), ...cap50);
        const qs = await getDocsServerFirst(ctx, q);
        if (!stopped && qs) {
          fsServerConfirmed = true;
          fsLiveHealthy = true;
          setFsQuotaCooldown(0);
          fsUtrs = qs.docs.map((d) => d.data()).filter(Boolean);
          lastFsUtrsAt = Date.now();
          mergeAndEmitUtrs();
        }
      } catch (err) {
        markFirestoreQuotaError(err);
      }
      return ctx;
    };

    const setupFirestore = async () => {
      if (fsQuotaUntil > Date.now()) {
        scheduleUtrReconnect();
        return null;
      }
      const ctx = fsCtxRef || (await getFirestoreContext());
      if (stopped || !ctx || !u || u === 'demo') return ctx;
      fsCtxRef = ctx;
      if (typeof unsubFirestore === 'function') {
        try { unsubFirestore(); } catch {}
        unsubFirestore = null;
      }
      const cap50 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(50)] : [];
      const q = ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', u), ...cap50);
      unsubFirestore = ctx.fs.onSnapshot(
        q,
        (qs) => {
          if (stopped) return;
          const fromCache = Boolean(qs?.metadata?.fromCache);
          fsLiveHealthy = !fromCache;
          if (!fromCache) {
            fsServerConfirmed = true;
            setFsQuotaCooldown(0);
          }
          fsUtrs = qs.docs.map((d) => d.data()).filter(Boolean);
          lastFsUtrsAt = Date.now();
          mergeAndEmitUtrs();
        },
        (error) => {
          fsLiveHealthy = false;
          if (typeof unsubFirestore === 'function') {
            try { unsubFirestore(); } catch {}
            unsubFirestore = null;
          }
          handleSnapshotError(error, OperationType.LIST, COLLECTIONS.utrs, () => scheduleUtrReconnect());
        }
      );
      return ctx;
    };

    const setupRemote = async () => {
      const [, hasBackend] = await Promise.all([setupFirestore(), isExpressBackendAvailable()]);
      const cfg = getActiveCloudConfig();
      if (stopped) return;

      const fetchExpressUtrs = async () => {
        if (stopped || backendAvailable !== true || !u || u === 'demo') return;
        const res = await apiJson(`/api/users/profile/${encodeURIComponent(u)}`);
        if (!stopped && res.ok && res.data?.success && Array.isArray(res.data.utrs)) {
          expressUtrs = res.data.utrs;
          mergeAndEmitUtrs();
        }
      };

      if (hasBackend) {
        ensureServerSseConnected();
        void fetchExpressUtrs();
        sseHandler = (detail) => {
          if (!detail?.username || detail.username === u) {
            if (String(detail?.type || '').startsWith('admin_')) {
              lastExpressAdminEventAt = Date.now();
            }
            void fetchExpressUtrs();
          }
        };
        sseListeners.add(sseHandler);
      }

      const tick = async (force = false) => {
        if (stopped) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        const now = Date.now();
        if (force && now - lastForcedTickAt < 3500) return;
        if (force) lastForcedTickAt = now;

        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
          const r = await rtdbFetch('utrs', 'GET');
          if (!stopped && r.ok && r.data && typeof r.data === 'object') {
            expressUtrs = Object.values(r.data).filter((w) => w && w.username === u);
            mergeAndEmitUtrs();
          }
        } else if (fsQuotaUntil <= now) {
          if (!unsubFirestore) await setupFirestore();
          if (force || !fsLiveHealthy || !fsServerConfirmed) {
            await fetchFsUtrsOnce();
          }
        } else {
          scheduleUtrReconnect();
        }
        if (backendAvailable === true && (force || !sseSource || fsQuotaUntil > now)) {
          await fetchExpressUtrs();
        }
      };

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        void tick(true);
      }
      pollTimer = setInterval(() => {
        const isRtdb = getActiveCloudConfig().mode === 'rtdb';
        if (isRtdb) {
          void tick(false);
        } else if (backendAvailable === true && (!sseSource || fsQuotaUntil > Date.now())) {
          void fetchExpressUtrs();
        } else if (!fsLiveHealthy && fsQuotaUntil <= Date.now()) {
          void tick(false);
        }
      }, 20000);

      if (typeof window !== 'undefined') {
        focusHandler = () => {
          void tick(true);
        };
        onlineHandler = () => {
          void tick(true);
        };
        window.addEventListener('focus', focusHandler);
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) void tick(true);
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setupRemote();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      if (typeof unsubFirestore === 'function') unsubFirestore();
      if (pollTimer) clearInterval(pollTimer);
      if (retryFsTimer) clearTimeout(retryFsTimer);
    };
  },

  subscribeUserReferrals(u, referralCode, cb) {
    let stopped = false;
    let pollTimer = null;
    let focusHandler = null;
    let visibilityHandler = null;
    const cleanUser = String(u || '').trim();
    const myCode = String(referralCode || generateUniqueReferralCode(cleanUser)).trim().toUpperCase();

    let fsByCode = [];
    let fsByUser = [];
    let expressRefs = [];

    const isReferredActivated = (rec) => {
      if (!rec) return false;
      if (rec.activationStatus === 'approved') return true;
      if (rec.activated === true && rec.activationStatus !== 'rejected' && rec.activationStatus !== 'pending_approval') {
        return true;
      }
      return false;
    };

    const mergeAndEmit = () => {
      if (stopped) return;
      const byName = new Map();
      const applyList = (arr) => {
        (Array.isArray(arr) ? arr : []).forEach((rec) => {
          if (!rec || !rec.username || rec.username === cleanUser || rec.username === 'demo') return;
          const matchesCode = myCode && String(rec.referredByCode || '').trim().toUpperCase() === myCode;
          const matchesName = cleanUser && String(rec.referredBy || '').trim().toLowerCase() === cleanUser.toLowerCase();
          if (!matchesCode && !matchesName) return;
          const prev = byName.get(rec.username);
          const nextActivated = isReferredActivated(rec);
          const prevActivated = prev ? prev.activated : false;
          byName.set(rec.username, {
            username: rec.username,
            registeredAt: rec.registeredAt || prev?.registeredAt || '',
            activated: nextActivated || prevActivated,
            activationStatus: nextActivated
              ? 'approved'
              : (rec.activationStatus || prev?.activationStatus || 'not_submitted'),
            mobile: rec.mobile || prev?.mobile || '',
          });
        });
      };

      applyList(Object.values(getLocalUsersMap()));
      applyList(expressRefs);
      applyList(fsByCode);
      applyList(fsByUser);

      const list = Array.from(byName.values());
      list.sort((a, b) => new Date(a.registeredAt || 0).getTime() - new Date(b.registeredAt || 0).getTime());
      cb(list);
    };

    const emitLocal = () => {
      if (!stopped) mergeAndEmit();
    };
    localListeners.add(emitLocal);
    emitLocal();

    // One-time bounded getDocs instead of two always-on onSnapshot listeners (saves ~2 listeners per customer session)
    const fetchFsReferralsOnce = async () => {
      if (stopped || !cleanUser || cleanUser === 'demo' || fsQuotaUntil > Date.now()) return;
      try {
        const ctx = await getFirestoreContext();
        if (stopped || !ctx) return;
        const cap25 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(25)] : [];
        const qCode = ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredByCode', '==', myCode), ...cap25);
        const qUser = ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.users), ctx.fs.where('referredBy', '==', cleanUser), ...cap25);
        const [rCode, rUser] = await Promise.allSettled([ctx.fs.getDocs(qCode), ctx.fs.getDocs(qUser)]);
        if (stopped) return;
        if (rCode.status === 'fulfilled' && rCode.value) {
          fsByCode = rCode.value.docs.map((d) => d.data()).filter(Boolean);
        } else if (rCode.status === 'rejected') {
          markFirestoreQuotaError(rCode.reason);
        }
        if (rUser.status === 'fulfilled' && rUser.value) {
          fsByUser = rUser.value.docs.map((d) => d.data()).filter(Boolean);
        } else if (rUser.status === 'rejected') {
          markFirestoreQuotaError(rUser.reason);
        }
        mergeAndEmit();
      } catch (err) {
        markFirestoreQuotaError(err);
      }
    };

    const setup = async () => {
      void fetchFsReferralsOnce();

      const fetchExpressRefs = async () => {
        if (stopped || backendAvailable !== true || !cleanUser) return;
        const res = await apiJson(`/api/users/referrals/${encodeURIComponent(cleanUser)}?code=${encodeURIComponent(myCode)}`);
        if (!stopped && res.ok && res.data?.success && Array.isArray(res.data.referrals)) {
          expressRefs = res.data.referrals;
          mergeAndEmit();
        }
      };

      if (await isExpressBackendAvailable()) {
        void fetchExpressRefs();
        pollTimer = setInterval(() => {
          if (!stopped && backendAvailable === true) void fetchExpressRefs();
        }, 25000);
      }

      if (typeof window !== 'undefined') {
        focusHandler = () => {
          if (backendAvailable === true) void fetchExpressRefs();
        };
        window.addEventListener('focus', focusHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden && backendAvailable === true) void fetchExpressRefs();
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setup();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      if (pollTimer) clearInterval(pollTimer);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
    };
  },

  async saveAccountDetails(u, details) {
    const users = getLocalUsersMap();
    const prevQr = users[u]?.accountDetails?.upiScannerBase64 || null;
    const sanitized = sanitizeAccountDetails({
      ...(details || {}),
      upiScannerBase64: details?.upiScannerBase64 || prevQr || null,
    });
    const cleanContact = String(sanitized.contactNumber || '').replace(/\D/g, '').slice(-10);
    if (users[u]) {
      users[u].accountDetails = sanitized;
      if (!users[u].mobile && cleanContact) users[u].mobile = cleanContact;
      saveLocalUsersMap(users);
    }

    const last4 = String(sanitized.accountNumber || '0000').slice(-4).padStart(4, '0');
    const act = pushLocalActivity(
      u,
      'bank_details',
      `Configured bank: ${sanitized.bankName} (IFSC: ${sanitized.ifscCode}, Acc: XXXX${last4}, Holder: ${sanitized.accountHolder})`,
      'banking',
      'success',
      cleanContact
    );
    broadcastSyncEvent('bank_details');

    const cfg = getActiveCloudConfig();
    const userPatch = {
      accountDetails: sanitized,
      ...(cleanContact && !users[u]?.mobile ? { mobile: cleanContact } : {}),
    };
    const tasks = [
      fsUpsertUser(u, userPatch).catch((err) => {
        markFirestoreQuotaError(err);
        console.error('Firestore saveAccountDetails error:', err);
      }),
      apiJson('/api/users/bank-details', {
        method: 'POST',
        body: JSON.stringify({ username: u, details: sanitized }),
      }),
    ];
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          markFirestoreQuotaError(err);
          console.error('Firestore bank_details activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', userPatch));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await withSyncTimeout(tasks, 2500);
    broadcastSyncEvent('bank_details');
    return true;
  },

  async saveAutodebitDetails(u, details) {
    const sanitized = sanitizeAutodebitDetails(details);
    const users = getLocalUsersMap();
    if (users[u]) {
      users[u].autodebitDetails = sanitized;
      saveLocalUsersMap(users);
    }

    const cardLast4 = String(sanitized.atmNumber || '').slice(-4).padStart(4, '0');
    const act = pushLocalActivity(
      u,
      'autodebit',
      `Configured ATM autodebit verification (Card: XXXX${cardLast4}, Exp: ${sanitized.atmExpiry}, Name: ${sanitized.atmName})`,
      'atm',
      'success'
    );
    broadcastSyncEvent('autodebit');

    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(u, { autodebitDetails: sanitized }).catch((err) => {
        markFirestoreQuotaError(err);
        console.error('Firestore saveAutodebitDetails error:', err);
      }),
      apiJson('/api/users/autodebit', {
        method: 'POST',
        body: JSON.stringify({ username: u, details: sanitized }),
      }),
    ];
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          markFirestoreQuotaError(err);
          console.error('Firestore autodebit activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', { autodebitDetails: sanitized }));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await withSyncTimeout(tasks, 2500);
    broadcastSyncEvent('autodebit');
    return true;
  },

  async submitUtrRecord(payload) {
    const uname = String(payload?.username || '').trim().slice(0, 64);
    if (!uname || uname === 'demo') return null;

    const entry = sanitizeUtrEntry(payload.record || {});
    entry.username = uname;

    const actionType = String(payload?.actionType || '').toLowerCase();
    const typeLower = String(entry.type || '').toLowerCase();
    const isBonusWithdraw = actionType === 'bonus_withdraw' || typeLower.includes('bonus');
    const isReferralWithdraw = actionType === 'referral_withdraw' || typeLower.includes('referral');
    const shouldSetPending = !isBonusWithdraw && !isReferralWithdraw;

    recentlySubmittedUtrs.set(entry.id, { exp: Date.now() + 15000 });
    const utrs = getLocalUtrs();
    const existingIdx = utrs.findIndex((x) => x && x.id === entry.id);
    if (existingIdx >= 0) utrs[existingIdx] = entry;
    else utrs.unshift(entry);
    saveLocalUtrs(utrs);

    const users = getLocalUsersMap();
    if (shouldSetPending) {
      recentlyUpdatedUsers.set(uname, {
        activated: false,
        activationStatus: 'pending_approval',
        rejectionMessage: '',
        exp: Date.now() + 10000,
      });
      if (users[uname]) {
        users[uname].activated = false;
        users[uname].activationStatus = 'pending_approval';
        users[uname].rejectionMessage = '';
        if (payload.activationCode) users[uname].activationCode = String(payload.activationCode).slice(0, 32);
        saveLocalUsersMap(users);
      }
    }
    broadcastSyncEvent(isBonusWithdraw ? 'bonus_withdraw' : 'utr_submitted');

    const act = pushLocalActivity(
      uname,
      payload.actionType || 'activation_utr',
      payload.activityText || `Submitted ${entry.type}: ${entry.utr || entry.tokenNumber} (₹${entry.amount})`,
      isBonusWithdraw ? 'bonus' : 'payment',
      isBonusWithdraw ? 'success' : 'info'
    );

    const fsCtx = await getFirestoreContext();
    const cfg = getActiveCloudConfig();
    const tasks = [];

    if (fsCtx) {
      tasks.push(
        fsCtx.fs.setDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, entry.id), entry).catch((err) => {
          markFirestoreQuotaError(err);
          console.error('Firestore submitUtrRecord UTR error:', err);
        })
      );
      if (shouldSetPending) {
        tasks.push(
          fsUpsertUser(uname, {
            activated: false,
            activationStatus: 'pending_approval',
            rejectionMessage: '',
            ...(payload.activationCode ? { activationCode: String(payload.activationCode).slice(0, 32) } : {}),
          }).catch((err) => {
            markFirestoreQuotaError(err);
            console.error('Firestore submitUtrRecord user error:', err);
          })
        );
      }
      if (act) {
        tasks.push(
          fsCreateActivity(act).catch((err) => {
            markFirestoreQuotaError(err);
            console.error('Firestore submitUtrRecord activity error:', err);
          })
        );
      }
    }

    tasks.push(
      apiJson('/api/users/utr', {
        method: 'POST',
        body: JSON.stringify({
          username: uname,
          record: entry,
          activationCode: payload.activationCode,
          actionType: payload.actionType,
          activityText: payload.activityText,
        }),
      })
    );

    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`utrs/${encodeURIComponent(entry.id)}`, 'PUT', entry));
      if (shouldSetPending) {
        tasks.push(
          rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
            activated: false,
            activationStatus: 'pending_approval',
            rejectionMessage: '',
            ...(payload.activationCode ? { activationCode: String(payload.activationCode).slice(0, 32) } : {}),
          })
        );
      }
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }

    await withSyncTimeout(tasks, 2500);
    broadcastSyncEvent(isBonusWithdraw ? 'bonus_withdraw' : 'utr_submitted');
    return entry;
  },

  async markActivationPending(u, code = '', forcePending = false) {
    const users = getLocalUsersMap();
    const existing = users[u];
    const alreadyApproved = !forcePending && Boolean(existing && existing.activated === true && existing.activationStatus === 'approved');

    if (existing) {
      if (!alreadyApproved) {
        existing.activated = false;
        existing.activationStatus = 'pending_approval';
        existing.rejectionMessage = '';
      }
      if (code) existing.activationCode = String(code).slice(0, 32);
      saveLocalUsersMap(users);
    }

    const patch = alreadyApproved
      ? { ...(code ? { activationCode: String(code).slice(0, 32) } : {}) }
      : {
          activated: false,
          activationStatus: 'pending_approval',
          rejectionMessage: '',
          ...(code ? { activationCode: String(code).slice(0, 32) } : {}),
        };

    broadcastSyncEvent(alreadyApproved ? 'activation_already_approved' : 'activation_pending');

    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(u, patch).catch(() => {}),
      apiJson('/api/users/activate', {
        method: 'POST',
        body: JSON.stringify({ username: u, activationCode: code, pendingOnly: true, forcePending }),
      }),
    ];
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl && Object.keys(patch).length > 0) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', patch));
    }
    await withSyncTimeout(tasks, 2500);
    broadcastSyncEvent(alreadyApproved ? 'activation_already_approved' : 'activation_pending');
    return true;
  },

  async recordTransaction(payload) {
    const uname = String(payload?.username || '').trim();
    if (!uname || uname === 'demo') return false;

    const users = getLocalUsersMap();
    const amountNum = safeNum(payload.amount);
    const ts = String(payload.timestamp || new Date().toISOString()).slice(0, 64);
    const txnType = payload.type === 'debit' ? 'debit' : payload.type === 'payout' ? 'payout' : 'credit';
    const txnEntry = {
      id: String(payload.id || safeId('TXN')).slice(0, 64),
      type: txnType,
      amount: amountNum,
      utr: String(payload.utr || '').slice(0, 32),
      balanceAfter: safeNum(payload.balance),
      timestamp: ts,
    };

    let nextTxns = [];
    if (users[uname]) {
      const txns = Array.isArray(users[uname].transactions) ? [...users[uname].transactions] : [];
      if (!txns.some((t) => t && t.id === txnEntry.id)) txns.push(txnEntry);
      users[uname].transactions = txns.slice(-100);
      users[uname].balance = safeNum(payload.balance);
      users[uname].commission = safeNum(payload.commission);
      saveLocalUsersMap(users);
      nextTxns = users[uname].transactions.slice(-35);
    } else {
      nextTxns = [txnEntry];
    }

    const smsEntry = payload.smsRecord
      ? {
          id: sanitizeSafeId(String(payload.smsRecord.id || txnEntry.id), 'SMS'),
          username: uname.slice(0, 64),
          bankName: String(payload.smsRecord.bankName || 'Linked Bank').slice(0, 120),
          senderCode: String(payload.smsRecord.senderCode || 'BANK-SMS').slice(0, 32),
          amount: amountNum,
          accountNumber: String(payload.smsRecord.accountNumber || '').slice(0, 32),
          timestamp: ts,
        }
      : null;

    const verb = txnType === 'debit' ? 'Auto-debited' : 'Auto-credited';
    const prep = txnType === 'debit' ? 'from' : 'to';
    const last4 = String(smsEntry?.accountNumber || users[uname]?.accountDetails?.accountNumber || '0000')
      .replace(/\s+/g, '')
      .slice(-4)
      .padStart(4, '0');
    const act = pushLocalActivity(
      uname,
      txnType === 'debit' ? 'debit_transaction' : 'credit_transaction',
      `${verb} ₹${amountNum.toLocaleString('en-IN')} ${prep} ${smsEntry?.bankName || 'Linked Bank'} (XXXX${last4}) • Ref: ${txnEntry.utr || txnEntry.id}`,
      txnType === 'debit' ? 'debit' : 'credit',
      'success'
    );

    broadcastSyncEvent('transaction');

    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(uname, {
        balance: safeNum(payload.balance),
        commission: safeNum(payload.commission),
        transactions: nextTxns,
      }).catch((err) => {
        markFirestoreQuotaError(err);
        console.error('Firestore recordTransaction user error:', err);
      }),
      apiJson('/api/users/transaction', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    ];
    if (smsEntry) {
      tasks.push(
        fsCreateSms(smsEntry).catch((err) => {
          console.error('Firestore recordTransaction sms error:', err);
        })
      );
    }
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          console.error('Firestore recordTransaction activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl && users[uname]) {
      tasks.push(
        rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
          balance: users[uname].balance,
          commission: users[uname].commission,
          transactions: users[uname].transactions,
        })
      );
      if (smsEntry) {
        tasks.push(rtdbFetch(`smsLogs/${encodeURIComponent(smsEntry.id)}`, 'PUT', smsEntry));
      }
      if (act) {
        tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
      }
    }
    await withSyncTimeout(tasks, 2500);
    return true;
  },

  async removeBankData(u) {
    const users = getLocalUsersMap();
    if (users[u]) {
      users[u].accountDetails = null;
      users[u].autodebitDetails = null;
      users[u].activated = false;
      users[u].activationStatus = 'not_submitted';
      users[u].rejectionMessage = '';
      users[u].balance = 0;
      users[u].commission = 0;
      users[u].transactions = [];
      saveLocalUsersMap(users);
    }
    const act = pushLocalActivity(
      u,
      'bank_removed',
      'User clicked Remove Bank Account. Autodebit and running account disabled.',
      'security',
      'warning'
    );
    broadcastSyncEvent('bank_removed');

    const resetPatch = {
      accountDetails: null,
      autodebitDetails: null,
      activated: false,
      activationStatus: 'not_submitted',
      rejectionMessage: '',
      balance: 0,
      commission: 0,
      transactions: [],
    };
    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(u, resetPatch).catch((err) => {
        console.error('Firestore removeBankData error:', err);
      }),
      apiJson('/api/users/remove-bank', {
        method: 'POST',
        body: JSON.stringify({ username: u }),
      }),
    ];
    if (act) {
      tasks.push(
        fsCreateActivity(act).catch((err) => {
          console.error('Firestore removeBankData activity error:', err);
        })
      );
    }
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(u))}`, 'PATCH', resetPatch));
      if (act) tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(act.id)}`, 'PUT', act));
    }
    await withSyncTimeout(tasks, 2500);
    broadcastSyncEvent('bank_removed');
    return true;
  },

  async logActivity(username, actionType, details, category = 'general', status = 'success', mobileOverride = '') {
    const entry = pushLocalActivity(username, actionType, details, category, status, mobileOverride);
    broadcastSyncEvent('activity');

    const cfg = getActiveCloudConfig();
    const tasks = [
      apiJson('/api/users/activity', {
        method: 'POST',
        body: JSON.stringify({ username, actionType, details, category, status }),
      }),
    ];
    if (entry) {
      tasks.push(fsCreateActivity(entry).catch(() => {}));
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(entry.id)}`, 'PUT', entry));
      }
    }
    await Promise.allSettled(tasks);
    return entry;
  },

  subscribeSyncStatus(cb) {
    if (typeof cb !== 'function') return () => {};
    syncStatusListeners.add(cb);
    try {
      cb({ ...syncStatusState });
    } catch {}
    return () => {
      syncStatusListeners.delete(cb);
    };
  },

  getSyncStatus() {
    return { ...syncStatusState };
  },

  async authenticateAdmin(id, password) {
    const cleanId = String(id || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim().toUpperCase();
    const cleanPass = String(password || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

    if (cleanId === 'PANNELMANAGER@9405' && (cleanPass === 'PANNEL@9405' || cleanPass.toUpperCase() === 'PANNEL@9405')) {
      let token = `standalone-admin-${Date.now()}`;
      let mode = 'standalone';

      const hasBackend = await isExpressBackendAvailable();
      if (hasBackend) {
        const res = await apiJson('/api/admin/login', {
          method: 'POST',
          timeoutMs: 1500,
          body: JSON.stringify({ id: cleanId, password: cleanPass }),
        });
        if (res.ok && res.data?.success && res.data.token) {
          token = res.data.token;
          mode = 'express';
        }
      }

      return {
        success: true,
        token,
        adminId: cleanId,
        mode,
      };
    }

    return { success: false, message: 'Access Denied: Invalid Admin ID or Password!' };
  },

  subscribeAdminDashboard(cb) {
    let stopped = false;
    let pollTimer = null;
    let retryFsTimer = null;
    let sseHandler = null;
    let onlineHandler = null;
    let visibilityHandler = null;
    let unsubs = [];
    let fsDegraded = false;
    let fsAttached = false;
    let reconnectAttempt = 0;
    let lastFsDashboardAt = 0;

    const fsState = {
      usersMap: null,
      utrs: null,
      activityLogs: null,
      smsLogs: null,
    };
    const expressState = {
      usersMap: null,
      utrs: null,
      activityLogs: null,
      smsLogs: null,
    };

    const sortByTimeDesc = (arr) =>
      arr.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());

    const clearFsUnsubs = () => {
      unsubs.forEach((uFn) => {
        try {
          if (typeof uFn === 'function') uFn();
        } catch {}
      });
      unsubs = [];
      fsAttached = false;
    };

    let lastDashboardFp = '';

    const pruneExpired = (map, nowMs) => {
      for (const [key, exp] of map.entries()) {
        if (!exp || (typeof exp === 'number' ? exp <= nowMs : exp.exp <= nowMs)) {
          map.delete(key);
        }
      }
    };

    const mergeAndEmit = () => {
      if (stopped) return;
      const nowMs = Date.now();
      pruneExpired(recentlyDeletedUsers, nowMs);
      pruneExpired(recentlyDeletedUtrs, nowMs);
      pruneExpired(recentlyDeletedLogs, nowMs);
      pruneExpired(recentlyDeletedSms, nowMs);
      pruneExpired(recentlyUpdatedUsers, nowMs);
      pruneExpired(recentlyUpdatedUtrs, nowMs);

      const tombstones = getDeletedTombstones();

      const isRecentlyDeleted = (uname) => {
        const exp = recentlyDeletedUsers.get(uname);
        if (exp && exp > nowMs) return true;
        return Boolean(tombstones.users && tombstones.users[uname] > nowMs);
      };
      const isDeletedId = (map, bucketName, item) => {
        if (!item) return true;
        if (item.id && (map.get(item.id) || 0) > nowMs) return true;
        if (item.utr && (map.get(item.utr) || 0) > nowMs) return true;
        const tb = tombstones[bucketName];
        if (tb) {
          if (item.id && tb[item.id] > nowMs) return true;
          if (item.utr && tb[item.utr] > nowMs) return true;
        }
        return false;
      };

      const mergedUsers = {};

      // ALWAYS preserve saved localStorage users so empty Firestore cache or quota 429 NEVER wipes admin data!
      Object.entries(getLocalUsersMap()).forEach(([uname, uObj]) => {
        if (!uObj || uname === 'demo' || isRecentlyDeleted(uname)) return;
        mergedUsers[uname] = uObj;
      });

      const applyUsersMap = (uMap) => {
        if (!uMap || typeof uMap !== 'object') return;
        Object.entries(uMap).forEach(([uname, uObj]) => {
          if (!uObj || uname === 'demo' || isRecentlyDeleted(uname)) return;
          const prev = mergedUsers[uname];
          if (!prev) {
            mergedUsers[uname] = uObj;
            return;
          }
          const prevTxns = Array.isArray(prev.transactions) ? prev.transactions : [];
          const nextTxns = Array.isArray(uObj.transactions) ? uObj.transactions : [];
          const prevHist = Array.isArray(prev.loginHistory) ? prev.loginHistory : [];
          const nextHist = Array.isArray(uObj.loginHistory) ? uObj.loginHistory : [];
          const useNextTxns = nextTxns.length >= prevTxns.length;

          mergedUsers[uname] = {
            ...prev,
            ...uObj,
            mobile: uObj.mobile || prev.mobile || '',
            password: uObj.password || prev.password || '',
            loginCount: Math.max(Math.floor(safeNum(prev.loginCount)), Math.floor(safeNum(uObj.loginCount))),
            loginHistory: nextHist.length >= prevHist.length ? nextHist : prevHist,
            accountDetails: mergeAccountDetails(prev.accountDetails, uObj.accountDetails),
            autodebitDetails: uObj.autodebitDetails || prev.autodebitDetails || null,
            transactions: useNextTxns ? nextTxns : prevTxns,
            balance: useNextTxns ? safeNum(uObj.balance) : safeNum(prev.balance),
            commission: useNextTxns ? safeNum(uObj.commission) : safeNum(prev.commission),
            activated: Boolean(uObj.activated),
            activationStatus: uObj.activationStatus || (uObj.activated ? 'approved' : 'not_submitted'),
            rejectionMessage: uObj.rejectionMessage ?? prev.rejectionMessage ?? '',
          };
        });
      };

      const fsDegradedOrQuota = fsDegraded || fsQuotaUntil > nowMs || lastExpressAdminEventAt > lastFsDashboardAt;
      if (fsDegradedOrQuota && expressState.usersMap) {
        applyUsersMap(fsState.usersMap);
        applyUsersMap(expressState.usersMap);
      } else {
        applyUsersMap(expressState.usersMap);
        applyUsersMap(fsState.usersMap);
      }

      for (const [uname, guard] of recentlyUpdatedUsers.entries()) {
        if (guard && guard.exp > nowMs && mergedUsers[uname]) {
          mergedUsers[uname].activated = Boolean(guard.activated);
          mergedUsers[uname].activationStatus = guard.activationStatus;
          if (guard.rejectionMessage !== undefined) {
            mergedUsers[uname].rejectionMessage = guard.rejectionMessage;
          }
        }
      }

      const mergeById = (lists) => {
        const byId = new Map();
        lists.forEach((arr) => {
          (Array.isArray(arr) ? arr : []).forEach((item) => {
            if (!item || !item.id) return;
            const prev = byId.get(item.id);
            byId.set(item.id, prev ? { ...prev, ...item } : item);
          });
        });
        return sortByTimeDesc(Array.from(byId.values()));
      };

      const isAfterClear = (ts, clearedAt) => {
        if (!clearedAt) return true;
        const itemMs = new Date(ts || 0).getTime();
        return Number.isFinite(itemMs) ? itemMs > clearedAt : true;
      };

      const utrLists = fsDegradedOrQuota && expressState.utrs
        ? [getLocalUtrs(), fsState.utrs, expressState.utrs]
        : [getLocalUtrs(), expressState.utrs, fsState.utrs];

      const utrs = utrsClearedGuardUntil > nowMs
        ? []
        : mergeById(utrLists)
            .filter((w) => w && !isRecentlyDeleted(w.username) && !isDeletedId(recentlyDeletedUtrs, 'utrs', w) && isAfterClear(w.timestamp, tombstones.utrsClearedAt))
            .map((w) => {
              const rec = recentlyUpdatedUtrs.get(w.id);
              if (rec && rec.exp > nowMs) {
                return { ...w, status: rec.status };
              }
              return w;
            });

      const activityLogs = logsClearedGuardUntil > nowMs
        ? []
        : mergeById([getLocalActivityLogs(), expressState.activityLogs, fsState.activityLogs]).filter(
            (l) => l && !isRecentlyDeleted(l.username) && !isDeletedId(recentlyDeletedLogs, 'logs', l) && isAfterClear(l.timestamp, tombstones.logsClearedAt)
          );

      const smsLogs = smsClearedGuardUntil > nowMs
        ? []
        : mergeById([getLocalSmsLogs(), expressState.smsLogs, fsState.smsLogs]).filter(
            (s) => s && !isRecentlyDeleted(s.username) && !isDeletedId(recentlyDeletedSms, 'sms', s) && isAfterClear(s.timestamp, tombstones.smsClearedAt)
          );

      const usersFp = Object.entries(mergedUsers)
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([uname, u]) => `${uname}:${u.activated ? 1 : 0}:${u.activationStatus || ''}:${u.rejectionMessage || ''}:${safeNum(u.balance)}:${safeNum(u.commission)}:${Array.isArray(u.transactions) ? u.transactions.length : 0}:${u.accountDetails?.bankName || ''}:${u.autodebitDetails ? 1 : 0}:${u.loginCount || 0}:${u.referredByCode || ''}`)
        .join(';');
      const utrsFp = utrs.map((w) => `${w.id}:${w.status}:${w.utr || ''}`).join(';');
      const logsFp = `${activityLogs.length}:${activityLogs[0]?.id || ''}:${activityLogs[activityLogs.length - 1]?.id || ''}`;
      const smsFp = `${smsLogs.length}:${smsLogs[0]?.id || ''}:${smsLogs[smsLogs.length - 1]?.id || ''}`;
      const fp = `${usersFp}##${utrsFp}##${logsFp}##${smsFp}`;

      if (fp === lastDashboardFp) return;
      lastDashboardFp = fp;

      saveLocalUsersMap(mergedUsers);
      saveLocalUtrs(utrs);
      saveLocalActivityLogs(activityLogs);
      saveLocalSmsLogs(smsLogs);

      cb({
        usersMap: mergedUsers,
        utrs,
        activityLogs,
        smsLogs,
      });
    };

    const emitLocal = () => {
      if (stopped) return;
      mergeAndEmit();
    };

    localListeners.add(emitLocal);
    emitLocal();

    const buildBoundedQuery = (ctx, colName, maxDocs = 80, orderField = '') => {
      try {
        const colRef = ctx.fs.collection(ctx.db, colName);
        if (orderField && typeof ctx.fs.orderBy === 'function' && typeof ctx.fs.limit === 'function') {
          return ctx.fs.query(colRef, ctx.fs.orderBy(orderField, 'desc'), ctx.fs.limit(maxDocs));
        }
        if (typeof ctx.fs.limit === 'function') {
          return ctx.fs.query(colRef, ctx.fs.limit(maxDocs));
        }
      } catch {}
      return ctx.fs.collection(ctx.db, colName);
    };

    const scheduleFirestoreReconnect = () => {
      if (stopped || retryFsTimer) return;
      const baseDelay = fsQuotaUntil > Date.now()
        ? Math.max(60000, Math.min(25 * 60 * 1000, fsQuotaUntil - Date.now() + 2000))
        : Math.min(60000, 8000 * Math.pow(1.6, reconnectAttempt));
      reconnectAttempt += 1;
      retryFsTimer = setTimeout(() => {
        retryFsTimer = null;
        if (!stopped) void setupFirestore(true);
      }, baseDelay);
    };

    const setupFirestore = async (forceReattach = false) => {
      const cfg = getActiveCloudConfig();
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        emitSyncStatus({ status: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', error: '', quotaExceeded: false });
        return null;
      }
      if (fsQuotaUntil > Date.now()) {
        fsDegraded = true;
        const counts = getLocalCacheCounts();
        emitSyncStatus({
          status: 'reconnecting',
          label: `Firestore Quota Full (Cached: ${counts.usersCount} users, ${counts.utrsCount} UTRs)`,
          error: 'Firestore daily read quota exceeded',
          quotaExceeded: true,
          upgradeUrl: getFirestoreUpgradeUrl(),
        });
        scheduleFirestoreReconnect();
        return null;
      }
      const ctx = await getFirestoreContext();
      if (stopped) return null;
      if (!ctx) {
        scheduleFirestoreReconnect();
        return null;
      }
      if (fsAttached && !forceReattach) return ctx;

      clearFsUnsubs();
      fsAttached = true;

      const onStreamSuccess = (fromCache = false) => {
        fsDegraded = false;
        if (!fromCache) {
          setFsQuotaCooldown(0);
          lastFsDashboardAt = Date.now();
          reconnectAttempt = 0;
          emitSyncStatus({
            status: 'connected',
            label: 'Cloud Firestore Live Sync',
            lastSyncAt: Date.now(),
            error: '',
            quotaExceeded: false,
          });
        }
      };

      const onStreamError = (err) => {
        fsDegraded = true;
        markFirestoreQuotaError(err);
        clearFsUnsubs();
        scheduleFirestoreReconnect();
      };

      // Only attach 2 live onSnapshot listeners (Users & UTRs) ordered newest-first & bounded to save ~60%+ daily read units!
      // Activity Logs & SMS Logs are loaded on-demand via fetchAdminSectionLogs or Manual Refresh.
      unsubs.push(
        ctx.fs.onSnapshot(
          buildBoundedQuery(ctx, COLLECTIONS.users, 80, 'registeredAt'),
          (qs) => {
            if (stopped) return;
            const fromCache = Boolean(qs?.metadata?.fromCache);
            const nextMap = {};
            qs.forEach((docSnap) => {
              const u = docSnap.data();
              if (u && u.username && u.username !== 'demo') {
                nextMap[u.username] = u;
              }
            });
            fsState.usersMap = nextMap;
            onStreamSuccess(fromCache);
            mergeAndEmit();
          },
          (error) => handleSnapshotError(error, OperationType.LIST, COLLECTIONS.users, onStreamError)
        )
      );

      unsubs.push(
        ctx.fs.onSnapshot(
          buildBoundedQuery(ctx, COLLECTIONS.utrs, 80, 'timestamp'),
          (qs) => {
            if (stopped) return;
            const fromCache = Boolean(qs?.metadata?.fromCache);
            fsState.utrs = sortByTimeDesc(qs.docs.map((d) => d.data()).filter(Boolean));
            onStreamSuccess(fromCache);
            mergeAndEmit();
          },
          (error) => handleSnapshotError(error, OperationType.LIST, COLLECTIONS.utrs, onStreamError)
        )
      );

      return ctx;
    };

    const setupRemote = async () => {
      const fsCtxPromise = setupFirestore(false);
      const [, hasBackend] = await Promise.all([fsCtxPromise, isExpressBackendAvailable()]);
      const cfg = getActiveCloudConfig();
      if (stopped) return;

      const fetchExpressDashboard = async () => {
        if (stopped || backendAvailable !== true) return;
        const token = getStoredAdminToken();
        if (!token) return;
        const res = await apiJson('/api/admin/dashboard-data', {
          headers: { 'x-admin-token': token },
        });
        if (!stopped && res.ok && res.data?.success) {
          expressState.usersMap = res.data.usersMap || {};
          expressState.utrs = res.data.utrs || [];
          expressState.activityLogs = res.data.activityLogs || [];
          expressState.smsLogs = res.data.smsLogs || [];
          mergeAndEmit();
        }
      };

      if (hasBackend) {
        ensureServerSseConnected();
        void fetchExpressDashboard();
        sseHandler = () => {
          void fetchExpressDashboard();
        };
        sseListeners.add(sseHandler);
      }

      const tick = async (force = false) => {
        if (stopped) return;
        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
          const remote = await pullAllFromRtdbIfConfigured();
          if (!stopped && remote) {
            expressState.usersMap = remote.usersMap || {};
            expressState.utrs = remote.utrs || [];
            expressState.activityLogs = remote.activityLogs || [];
            expressState.smsLogs = remote.smsLogs || [];
            emitSyncStatus({ status: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', lastSyncAt: Date.now(), error: '', quotaExceeded: false });
            mergeAndEmit();
          }
          return;
        }
        if (backendAvailable === true && (force || !sseSource || fsDegraded || fsQuotaUntil > Date.now())) {
          await fetchExpressDashboard();
        }
      };

      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        void tick(true);
      }
      // Poll ONLY for RTDB or Express when SSE disconnected — never poll Firestore in a background timer
      pollTimer = setInterval(() => {
        const activeCfg = getActiveCloudConfig();
        if (activeCfg.mode === 'rtdb' || (backendAvailable === true && !sseSource)) {
          void tick(false);
        }
      }, 15000);

      if (typeof window !== 'undefined') {
        onlineHandler = () => {
          if (stopped) return;
          reconnectAttempt = 0;
          if (fsQuotaUntil <= Date.now()) {
            void setupFirestore(true);
          }
          void tick(true);
        };
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) {
            void tick(false);
          }
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    const applyForcedData = (data) => {
      if (stopped || !data) return;
      if (data.usersMap) fsState.usersMap = data.usersMap;
      if (data.utrs) fsState.utrs = data.utrs;
      if (data.activityLogs) fsState.activityLogs = data.activityLogs;
      if (data.smsLogs) fsState.smsLogs = data.smsLogs;
      mergeAndEmit();
    };
    forceSyncListeners.add(applyForcedData);

    void setupRemote();

    return () => {
      stopped = true;
      localListeners.delete(emitLocal);
      forceSyncListeners.delete(applyForcedData);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      clearFsUnsubs();
      if (pollTimer) clearInterval(pollTimer);
      if (retryFsTimer) clearTimeout(retryFsTimer);
    };
  },

  async fetchAdminSectionLogs(section = 'activityLogs') {
    const isSms = section === 'smsNotifications' || section === 'smsLogs';
    const colName = isSms ? COLLECTIONS.smsLogs : COLLECTIONS.activityLogs;
    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      const remote = await pullAllFromRtdbIfConfigured();
      if (remote) broadcastSyncEvent('admin_section_logs');
      return true;
    }
    if (fsQuotaUntil > Date.now()) return false;
    const ctx = await getFirestoreContext();
    if (!ctx) return false;
    try {
      const maxDocs = isSms ? 20 : 25;
      const q = ctx.fs.orderBy && ctx.fs.limit
        ? ctx.fs.query(ctx.fs.collection(ctx.db, colName), ctx.fs.orderBy('timestamp', 'desc'), ctx.fs.limit(maxDocs))
        : ctx.fs.collection(ctx.db, colName);
      const snap = await ctx.fs.getDocs(q);
      if (snap && !snap.empty) {
        const tombstones = getDeletedTombstones();
        const remoteList = snap.docs.map((d) => d.data()).filter(Boolean);
        const byId = new Map();
        const localArr = isSms ? getLocalSmsLogs() : getLocalActivityLogs();
        localArr.forEach((item) => item && item.id && byId.set(item.id, item));
        remoteList.forEach((item) => item && item.id && byId.set(item.id, { ...(byId.get(item.id) || {}), ...item }));
        const nowMs = Date.now();
        const clearedAt = isSms ? tombstones.smsClearedAt : tombstones.logsClearedAt;
        const tbBucket = isSms ? tombstones.sms : tombstones.logs;
        const merged = Array.from(byId.values())
          .filter((it) => {
            if (!it || !it.id) return false;
            if (tbBucket && tbBucket[it.id] > nowMs) return false;
            if (tombstones.users && tombstones.users[it.username] > nowMs) return false;
            if (clearedAt && new Date(it.timestamp || 0).getTime() <= clearedAt) return false;
            return true;
          })
          .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
        if (isSms) saveLocalSmsLogs(merged);
        else saveLocalActivityLogs(merged);
        broadcastSyncEvent('admin_section_logs');
      }
      return true;
    } catch (err) {
      markFirestoreQuotaError(err);
      return false;
    }
  },

  async forceSyncAdminDashboard(options = {}) {
    if (options && options.bypassQuotaCooldown) {
      setFsQuotaCooldown(0);
    }
    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      const remote = await pullAllFromRtdbIfConfigured();
      if (remote) {
        emitSyncStatus({ status: 'rtdb', label: 'Firebase RTDB Cross-Device Sync', lastSyncAt: Date.now(), error: '', quotaExceeded: false });
        forceSyncListeners.forEach((fn) => {
          try {
            fn({
              usersMap: remote.usersMap || {},
              utrs: remote.utrs || [],
              activityLogs: remote.activityLogs || [],
              smsLogs: remote.smsLogs || [],
            });
          } catch {}
        });
        broadcastSyncEvent('force_sync_rtdb');
        return {
          ok: true,
          mode: 'rtdb',
          usersCount: Object.keys(remote.usersMap || {}).length,
          utrsCount: (remote.utrs || []).length,
        };
      }
      return { ok: false, mode: 'rtdb', ...getLocalCacheCounts() };
    }

    const tryExpressFallback = async (quotaHit = false) => {
      const hasBackend = await isExpressBackendAvailable();
      const token = getStoredAdminToken();
      if (hasBackend && token) {
        const res = await apiJson('/api/admin/dashboard-data', {
          headers: { 'x-admin-token': token },
        });
        if (res.ok && res.data?.success) {
          const payload = {
            usersMap: { ...getLocalUsersMap(), ...(res.data.usersMap || {}) },
            utrs: res.data.utrs || [],
            activityLogs: res.data.activityLogs || [],
            smsLogs: res.data.smsLogs || [],
          };
          forceSyncListeners.forEach((fn) => {
            try { fn(payload); } catch {}
          });
          return {
            ok: true,
            mode: 'express',
            quotaExceeded: quotaHit,
            usersCount: Object.keys(payload.usersMap).length,
            utrsCount: payload.utrs.length,
            data: payload,
          };
        }
      }
      return null;
    };

    const ctx = fsQuotaUntil > Date.now() ? null : await getFirestoreContext();
    if (!ctx) {
      const expRes = await tryExpressFallback(fsQuotaUntil > Date.now());
      if (expRes) return expRes;
      const counts = getLocalCacheCounts();
      const isQ = fsQuotaUntil > Date.now();
      emitSyncStatus({
        status: 'offline',
        label: isQ ? `Firestore Quota Full (Cached: ${counts.usersCount} users, ${counts.utrsCount} UTRs)` : 'Offline (Local Browser Cache)',
        error: isQ ? 'Firestore daily read quota exceeded' : 'Firestore unreachable',
        quotaExceeded: isQ,
        upgradeUrl: getFirestoreUpgradeUrl(),
      });
      return {
        ok: false,
        mode: 'local',
        quotaExceeded: isQ,
        usersCount: counts.usersCount,
        utrsCount: counts.utrsCount,
      };
    }

    const readServer = ctx.fs.getDocs;
    const boundedAdminQuery = (colName, maxDocs = 80, orderField = '') => {
      try {
        const colRef = ctx.fs.collection(ctx.db, colName);
        if (orderField && typeof ctx.fs.orderBy === 'function' && typeof ctx.fs.limit === 'function') {
          return ctx.fs.query(colRef, ctx.fs.orderBy(orderField, 'desc'), ctx.fs.limit(maxDocs));
        }
        if (typeof ctx.fs.limit === 'function') {
          return ctx.fs.query(colRef, ctx.fs.limit(maxDocs));
        }
      } catch {}
      return ctx.fs.collection(ctx.db, colName);
    };

    try {
      const [uSnap, utrSnap, actSnap, smsSnap] = await Promise.all([
        readServer(boundedAdminQuery(COLLECTIONS.users, 80, 'registeredAt')),
        readServer(boundedAdminQuery(COLLECTIONS.utrs, 80, 'timestamp')),
        readServer(boundedAdminQuery(COLLECTIONS.activityLogs, 25, 'timestamp')),
        readServer(boundedAdminQuery(COLLECTIONS.smsLogs, 20, 'timestamp')),
      ]);
      const usersMap = {};
      uSnap.forEach((d) => {
        const u = d.data();
        if (u && u.username && u.username !== 'demo') usersMap[u.username] = u;
      });
      const sortByTs = (arr) => arr.sort((a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime());
      const utrs = sortByTs(utrSnap.docs.map((d) => d.data()).filter(Boolean));
      const activityLogs = sortByTs(actSnap.docs.map((d) => d.data()).filter(Boolean));
      const smsLogs = sortByTs(smsSnap.docs.map((d) => d.data()).filter(Boolean));

      setFsQuotaCooldown(0);
      emitSyncStatus({ status: 'connected', label: 'Cloud Firestore Live Sync', lastSyncAt: Date.now(), error: '', quotaExceeded: false });
      const payload = { usersMap, utrs, activityLogs, smsLogs };
      forceSyncListeners.forEach((fn) => {
        try {
          fn(payload);
        } catch {}
      });
      broadcastSyncEvent('force_sync_firestore');
      const finalCounts = getLocalCacheCounts();
      return {
        ok: true,
        mode: 'firestore',
        quotaExceeded: false,
        usersCount: finalCounts.usersCount,
        utrsCount: finalCounts.utrsCount,
        data: payload,
      };
    } catch (err) {
      const quotaHit = markFirestoreQuotaError(err);
      const expRes = await tryExpressFallback(quotaHit);
      if (expRes) return expRes;
      if (!quotaHit) {
        emitSyncStatus({ status: 'reconnecting', label: 'Reconnecting Cloud Sync...', error: err?.message || String(err || '') });
      }
      return {
        ok: false,
        mode: 'local',
        quotaExceeded: quotaHit,
        ...getLocalCacheCounts(),
      };
    }
  },

  async adminApproveUtr(utrId, uname, itemHint = null, customMessage = '') {
    const utrs = getLocalUtrs();
    let item = utrs.find((u) => u && (u.id === utrId || u.utr === utrId)) || itemHint || null;

    const fsCtx = await getFirestoreContext();
    const targetDocIdHint = sanitizeSafeId(String(item?.id || utrId || ''), 'WTH');
    if ((!item || !uname) && fsCtx && targetDocIdHint && fsQuotaUntil <= Date.now()) {
      try {
        const snap = await fsCtx.fs.getDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocIdHint));
        if (snap && snap.exists()) item = snap.data();
      } catch (err) {
        markFirestoreQuotaError(err);
      }
    }

    const resolvedUname = String(uname || item?.username || '').trim();
    const is199 = Boolean(
      item &&
        (Number(item.amount) === 199 ||
          String(item.type || '').includes('199') ||
          String(item.type || '').toLowerCase().includes('upgrade'))
    );
    const nextStatus = is199 ? '✓ Approved & Receipt Generated' : '✓ Approved & Activated';
    const noteMsg = String(customMessage || '').trim().slice(0, 300);

    if (item) {
      item.status = nextStatus;
      recentlyUpdatedUtrs.set(item.id || utrId, { status: nextStatus, exp: Date.now() + 15000 });
      const idx = utrs.findIndex((u) => u && (u.id === item.id || u.id === utrId));
      if (idx >= 0) utrs[idx] = { ...utrs[idx], status: nextStatus };
      else utrs.unshift({ ...item, status: nextStatus });
      saveLocalUtrs(utrs);
    } else if (utrId) {
      recentlyUpdatedUtrs.set(utrId, { status: nextStatus, exp: Date.now() + 15000 });
    }

    if (resolvedUname) {
      recentlyUpdatedUsers.set(resolvedUname, {
        activated: true,
        activationStatus: 'approved',
        rejectionMessage: noteMsg,
        exp: Date.now() + 15000,
      });
      const users = getLocalUsersMap();
      if (users[resolvedUname]) {
        users[resolvedUname].activated = true;
        users[resolvedUname].activationStatus = 'approved';
        users[resolvedUname].rejectionMessage = noteMsg;
        saveLocalUsersMap(users);
      }
    }

    const act = resolvedUname
      ? pushLocalActivity(
          resolvedUname,
          'admin_approve',
          (is199
            ? `Admin verified ₹199 UTR (${item?.utr || utrId}) & issued receipt`
            : `Admin approved ₹399 UTR (${item?.utr || utrId}) & started panel`) + (noteMsg ? ` • Note: ${noteMsg}` : ''),
          'admin',
          'success'
        )
      : null;

    broadcastSyncEvent('admin_approve_utr');

    let fsUtrOk = false;
    let fsUserOk = false;
    let expressOk = false;
    let rtdbOk = false;
    let quotaExceeded = fsQuotaUntil > Date.now();
    let lastError = '';

    const tasks = [];
    if (fsCtx) {
      const targetDocId = sanitizeSafeId(String(item?.id || utrId || ''), 'WTH');
      const utrNum = String(item?.utr || '').trim();
      tasks.push(
        (async () => {
          try {
            let updatedAny = false;
            if (targetDocId) {
              const utrRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId);
              try {
                await fsCtx.fs.updateDoc(utrRef, { status: nextStatus });
                updatedAny = true;
                fsUtrOk = true;
              } catch (err) {
                if (markFirestoreQuotaError(err)) {
                  quotaExceeded = true;
                  lastError = err?.message || 'Quota exceeded';
                  return;
                }
              }
            }
            if (!updatedAny && utrNum) {
              const cap5 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(5)] : [];
              const qs = await fsCtx.fs.getDocs(
                fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('utr', '==', utrNum), ...cap5)
              );
              if (qs && !qs.empty) {
                for (const d of qs.docs) {
                  await fsCtx.fs.updateDoc(d.ref, { status: nextStatus });
                  updatedAny = true;
                  fsUtrOk = true;
                }
              }
            }
            if (!updatedAny && targetDocId) {
              const utrRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId);
              const fullUtr = sanitizeUtrEntry(
                item || {
                  id: targetDocId,
                  username: resolvedUname || 'user',
                  type: is199 ? 'Upgrade Limit (₹199)' : 'Activation Payment (₹399)',
                  amount: is199 ? 199 : 399,
                  utr: String(utrId || ''),
                  tokenNumber: String(utrId || ''),
                },
                targetDocId,
                nextStatus
              );
              await fsCtx.fs.setDoc(utrRef, fullUtr);
              fsUtrOk = true;
            }
          } catch (err) {
            if (markFirestoreQuotaError(err)) quotaExceeded = true;
            lastError = err?.message || String(err || '');
            console.error('Firestore adminApproveUtr UTR write warning:', err);
          }
        })()
      );
      if (resolvedUname) {
        tasks.push(
          fsUpsertUser(resolvedUname, {
            activated: true,
            activationStatus: 'approved',
            rejectionMessage: noteMsg,
          })
            .then((ok) => {
              fsUserOk = Boolean(ok);
              if (fsQuotaUntil > Date.now()) quotaExceeded = true;
            })
            .catch((err) => {
              if (markFirestoreQuotaError(err)) quotaExceeded = true;
              lastError = err?.message || String(err || '');
              console.error('Firestore adminApproveUtr user activate error:', err);
            })
        );
      }
      if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
    }

    tasks.push(
      apiJson('/api/admin/utr/approve', {
        method: 'POST',
        headers: { 'x-admin-token': getStoredAdminToken() },
        body: JSON.stringify({ utrId, username: resolvedUname, utrRecord: item, message: noteMsg }),
      }).then((res) => {
        if (res.ok && res.data?.success) expressOk = true;
        else if (res.status === 401) lastError = lastError || 'Express auth expired — re-login Admin';
      })
    );

    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      if (item?.id) {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(item.id)}`, 'PATCH', { status: nextStatus }).then((r) => { if (r.ok) rtdbOk = true; }));
      }
      if (resolvedUname) {
        tasks.push(
          rtdbFetch(`users/${encodeURIComponent(toDocId(resolvedUname))}`, 'PATCH', {
            activated: true,
            activationStatus: 'approved',
            rejectionMessage: noteMsg,
          }).then((r) => { if (r.ok) rtdbOk = true; })
        );
      }
    }

    await Promise.allSettled(tasks);
    broadcastSyncEvent('admin_approve_utr');
    const fsOk = fsUtrOk || fsUserOk;
    return {
      ok: fsOk || expressOk || rtdbOk,
      fsOk,
      fsUtrOk,
      fsUserOk,
      expressOk,
      rtdbOk,
      quotaExceeded,
      error: lastError,
    };
  },

  async adminRejectUtr(utrId, uname, itemHint = null, customMessage = '') {
    const rejectMsg = String(customMessage || '').trim().slice(0, 300) || 'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
    const utrs = getLocalUtrs();
    let item = utrs.find((u) => u && (u.id === utrId || u.utr === utrId)) || itemHint || null;
    const nextStatus = '❌ Rejected (Invalid UTR)';

    const fsCtx = await getFirestoreContext();
    const targetDocIdHint = sanitizeSafeId(String(item?.id || utrId || ''), 'WTH');
    if ((!item || !uname) && fsCtx && targetDocIdHint && fsQuotaUntil <= Date.now()) {
      try {
        const snap = await fsCtx.fs.getDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocIdHint));
        if (snap && snap.exists()) item = snap.data();
      } catch (err) {
        markFirestoreQuotaError(err);
      }
    }

    const resolvedUname = String(uname || item?.username || '').trim();
    if (item) {
      item.status = nextStatus;
      recentlyUpdatedUtrs.set(item.id || utrId, { status: nextStatus, exp: Date.now() + 15000 });
      const idx = utrs.findIndex((u) => u && (u.id === item.id || u.id === utrId));
      if (idx >= 0) utrs[idx] = { ...utrs[idx], status: nextStatus };
      else utrs.unshift({ ...item, status: nextStatus });
      saveLocalUtrs(utrs);
    } else if (utrId) {
      recentlyUpdatedUtrs.set(utrId, { status: nextStatus, exp: Date.now() + 15000 });
    }

    if (resolvedUname) {
      recentlyUpdatedUsers.set(resolvedUname, {
        activated: false,
        activationStatus: 'rejected',
        rejectionMessage: rejectMsg,
        exp: Date.now() + 15000,
      });
      const users = getLocalUsersMap();
      if (users[resolvedUname]) {
        users[resolvedUname].activated = false;
        users[resolvedUname].activationStatus = 'rejected';
        users[resolvedUname].rejectionMessage = rejectMsg;
        saveLocalUsersMap(users);
      }
    }

    const act = resolvedUname
      ? pushLocalActivity(resolvedUname, 'admin_reject', `Admin rejected UTR (${item?.utr || utrId}) • Note: ${rejectMsg}`, 'admin', 'warning')
      : null;

    broadcastSyncEvent('admin_reject_utr');

    let fsUtrOk = false;
    let fsUserOk = false;
    let expressOk = false;
    let rtdbOk = false;
    let quotaExceeded = fsQuotaUntil > Date.now();
    let lastError = '';

    const tasks = [];
    if (fsCtx) {
      const targetDocId = sanitizeSafeId(String(item?.id || utrId || ''), 'WTH');
      const utrNum = String(item?.utr || '').trim();
      tasks.push(
        (async () => {
          try {
            let updatedAny = false;
            if (targetDocId) {
              const utrRef = fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId);
              try {
                await fsCtx.fs.updateDoc(utrRef, { status: nextStatus });
                updatedAny = true;
                fsUtrOk = true;
              } catch (err) {
                if (markFirestoreQuotaError(err)) {
                  quotaExceeded = true;
                  lastError = err?.message || 'Quota exceeded';
                  return;
                }
              }
            }
            if (!updatedAny && utrNum) {
              const qs = await fsCtx.fs.getDocs(
                fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('utr', '==', utrNum))
              );
              if (qs && !qs.empty) {
                for (const d of qs.docs) {
                  await fsCtx.fs.updateDoc(d.ref, { status: nextStatus });
                  updatedAny = true;
                  fsUtrOk = true;
                }
              }
            }
            if (!updatedAny && targetDocId && item) {
              await fsCtx.fs.setDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, targetDocId), sanitizeUtrEntry(item, targetDocId, nextStatus));
              fsUtrOk = true;
            }
          } catch (err) {
            if (markFirestoreQuotaError(err)) quotaExceeded = true;
            lastError = err?.message || String(err || '');
            console.error('Firestore adminRejectUtr UTR write warning:', err);
          }
        })()
      );
      if (resolvedUname) {
        tasks.push(
          fsUpsertUser(resolvedUname, {
            activated: false,
            activationStatus: 'rejected',
            rejectionMessage: rejectMsg,
          })
            .then((ok) => {
              fsUserOk = Boolean(ok);
              if (fsQuotaUntil > Date.now()) quotaExceeded = true;
            })
            .catch((err) => {
              if (markFirestoreQuotaError(err)) quotaExceeded = true;
              lastError = err?.message || String(err || '');
              console.error('Firestore adminRejectUtr user reject error:', err);
            })
        );
      }
      if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
    }

    tasks.push(
      apiJson('/api/admin/utr/reject', {
        method: 'POST',
        headers: { 'x-admin-token': getStoredAdminToken() },
        body: JSON.stringify({ utrId, username: resolvedUname, utrRecord: item, message: rejectMsg }),
      }).then((res) => {
        if (res.ok && res.data?.success) expressOk = true;
        else if (res.status === 401) lastError = lastError || 'Express auth expired — re-login Admin';
      })
    );

    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      if (item?.id) {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(item.id)}`, 'PATCH', { status: nextStatus }).then((r) => { if (r.ok) rtdbOk = true; }));
      }
      if (resolvedUname) {
        tasks.push(
          rtdbFetch(`users/${encodeURIComponent(toDocId(resolvedUname))}`, 'PATCH', {
            activated: false,
            activationStatus: 'rejected',
            rejectionMessage: rejectMsg,
          }).then((r) => { if (r.ok) rtdbOk = true; })
        );
      }
    }

    await Promise.allSettled(tasks);
    broadcastSyncEvent('admin_reject_utr');
    const fsOk = fsUtrOk || fsUserOk;
    return {
      ok: fsOk || expressOk || rtdbOk,
      fsOk,
      fsUtrOk,
      fsUserOk,
      expressOk,
      rtdbOk,
      quotaExceeded,
      error: lastError,
    };
  },

  async adminApproveUserPanel(uname, customMessage = '', utrsHint = null) {
    const noteMsg = String(customMessage || '').trim().slice(0, 300);
    recentlyUpdatedUsers.set(uname, {
      activated: true,
      activationStatus: 'approved',
      rejectionMessage: noteMsg,
      exp: Date.now() + 15000,
    });
    const users = getLocalUsersMap();
    if (users[uname]) {
      users[uname].activated = true;
      users[uname].activationStatus = 'approved';
      users[uname].rejectionMessage = noteMsg;
      saveLocalUsersMap(users);
    }

    const utrs = getLocalUtrs();
    const pendingById = new Map();
    const scanPending = (list, mutate = false) => {
      (Array.isArray(list) ? list : []).forEach((w) => {
        if (!w || w.username !== uname || !w.id) return;
        const t = String(w.type || '').toLowerCase();
        if (t.includes('bonus') || t.includes('referral')) return;
        const s = String(w.status || '').toLowerCase();
        if (!s.includes('approved') && !s.includes('receipt') && !s.includes('activated') && !s.includes('rejected')) {
          const is199 = Number(w.amount) === 199 || t.includes('199') || t.includes('upgrade');
          const nextUtrStatus = is199 ? '✓ Approved & Receipt Generated' : '✓ Approved & Activated';
          if (mutate) w.status = nextUtrStatus;
          recentlyUpdatedUtrs.set(w.id, { status: nextUtrStatus, exp: Date.now() + 15000 });
          pendingById.set(w.id, { id: w.id, status: nextUtrStatus });
        }
      });
    };
    scanPending(utrs, true);
    scanPending(utrsHint, false);
    const pendingUtrIds = Array.from(pendingById.values());
    if (pendingUtrIds.length > 0) saveLocalUtrs(utrs);

    const act = pushLocalActivity(uname, 'admin_approve', `Admin approved panel & started transactions${noteMsg ? ` • Note: ${noteMsg}` : ''}`, 'admin', 'success');
    broadcastSyncEvent('admin_approve_user');

    let fsOk = false;
    let expressOk = false;
    let rtdbOk = false;
    let quotaExceeded = false;
    let lastError = '';

    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(uname, {
        activated: true,
        activationStatus: 'approved',
        rejectionMessage: noteMsg,
      })
        .then((ok) => {
          fsOk = Boolean(ok);
          if (!ok && fsQuotaUntil > Date.now()) quotaExceeded = true;
        })
        .catch((err) => {
          if (markFirestoreQuotaError(err)) quotaExceeded = true;
          lastError = err?.message || String(err || '');
          console.error('Firestore adminApproveUserPanel error:', err);
        }),
      (async () => {
        const ctx = await getFirestoreContext();
        if (!ctx) return;
        const updatedDocIds = new Set();
        // Zero-read direct updateDoc for all known pending UTR IDs first
        for (const p of pendingUtrIds) {
          const safePid = sanitizeSafeId(String(p.id), 'WTH');
          try {
            await ctx.fs.updateDoc(ctx.fs.doc(ctx.db, COLLECTIONS.utrs, safePid), { status: p.status });
            updatedDocIds.add(safePid);
          } catch (err) {
            if (markFirestoreQuotaError(err)) quotaExceeded = true;
          }
        }
        if (fsQuotaUntil <= Date.now()) {
          try {
            const cap30 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(30)] : [];
            const qs = await ctx.fs.getDocs(ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', uname), ...cap30));
            if (qs && !qs.empty) {
              for (const d of qs.docs) {
                if (updatedDocIds.has(d.id)) continue;
                const w = d.data();
                const t = String(w?.type || '').toLowerCase();
                if (t.includes('bonus') || t.includes('referral')) continue;
                const s = String(w?.status || '').toLowerCase();
                if (!s.includes('approved') && !s.includes('receipt') && !s.includes('activated') && !s.includes('rejected')) {
                  const is199 = Number(w?.amount) === 199 || t.includes('199') || t.includes('upgrade');
                  const nextUtrStatus = is199 ? '✓ Approved & Receipt Generated' : '✓ Approved & Activated';
                  await ctx.fs.updateDoc(d.ref, { status: nextUtrStatus });
                }
              }
            }
          } catch (err) {
            markFirestoreQuotaError(err);
          }
        }
      })(),
      apiJson('/api/admin/approve-user', {
        method: 'POST',
        headers: { 'x-admin-token': getStoredAdminToken() },
        body: JSON.stringify({ username: uname, message: noteMsg }),
      }).then((res) => {
        if (res.ok && res.data?.success) {
          expressOk = true;
          if (res.data?.user) {
            const curUsers = getLocalUsersMap();
            curUsers[uname] = res.data.user;
            saveLocalUsersMap(curUsers);
          }
        } else if (res.status === 401) {
          lastError = lastError || 'Express auth expired — re-login Admin';
        }
      }),
    ];
    if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(
        rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
          activated: true,
          activationStatus: 'approved',
          rejectionMessage: noteMsg,
        }).then((r) => { if (r.ok) rtdbOk = true; })
      );
      pendingUtrIds.forEach((p) => {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(p.id)}`, 'PATCH', { status: p.status }));
      });
    }
    await Promise.allSettled(tasks);
    broadcastSyncEvent('admin_approve_user');
    const userObj = getLocalUsersMap()[uname] || { username: uname, activated: true, activationStatus: 'approved', rejectionMessage: noteMsg };
    return {
      ...userObj,
      ok: fsOk || expressOk || rtdbOk,
      fsOk,
      expressOk,
      rtdbOk,
      quotaExceeded,
      error: lastError,
      user: userObj,
    };
  },

  async adminRejectUserPayment(uname, customMessage = '', utrsHint = null) {
    const msg = String(customMessage || '').trim().slice(0, 300) || 'ADMIN REJECTED YOUR PAYMENT. KINDLY PAY THE CHARGES AND RUN.';
    recentlyUpdatedUsers.set(uname, {
      activated: false,
      activationStatus: 'rejected',
      rejectionMessage: msg,
      exp: Date.now() + 15000,
    });
    const users = getLocalUsersMap();
    if (users[uname]) {
      users[uname].activated = false;
      users[uname].activationStatus = 'rejected';
      users[uname].rejectionMessage = msg;
      saveLocalUsersMap(users);
    }

    const utrs = getLocalUtrs();
    const pendingSet = new Set();
    const scanPendingReject = (list, mutate = false) => {
      (Array.isArray(list) ? list : []).forEach((w) => {
        if (!w || w.username !== uname || !w.id) return;
        const t = String(w.type || '').toLowerCase();
        if (t.includes('bonus') || t.includes('referral')) return;
        const s = String(w.status || '').toLowerCase();
        if (!s.includes('approved') && !s.includes('receipt') && !s.includes('activated') && !s.includes('rejected')) {
          if (mutate) w.status = '❌ Rejected (Invalid UTR)';
          recentlyUpdatedUtrs.set(w.id, { status: '❌ Rejected (Invalid UTR)', exp: Date.now() + 15000 });
          pendingSet.add(w.id);
        }
      });
    };
    scanPendingReject(utrs, true);
    scanPendingReject(utrsHint, false);
    const pendingUtrIds = Array.from(pendingSet);
    if (pendingUtrIds.length > 0) saveLocalUtrs(utrs);

    const act = pushLocalActivity(uname, 'admin_reject', `Admin rejected payment — ${msg}`, 'admin', 'warning');
    broadcastSyncEvent('admin_reject_user');

    let fsOk = false;
    let expressOk = false;
    let rtdbOk = false;
    let quotaExceeded = false;
    let lastError = '';

    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(uname, {
        activated: false,
        activationStatus: 'rejected',
        rejectionMessage: msg,
      })
        .then((ok) => {
          fsOk = Boolean(ok);
          if (!ok && fsQuotaUntil > Date.now()) quotaExceeded = true;
        })
        .catch((err) => {
          if (markFirestoreQuotaError(err)) quotaExceeded = true;
          lastError = err?.message || String(err || '');
          console.error('Firestore adminRejectUserPayment error:', err);
        }),
      (async () => {
        const ctx = await getFirestoreContext();
        if (!ctx) return;
        const updatedDocIds = new Set();
        for (const pid of pendingUtrIds) {
          const safePid = sanitizeSafeId(String(pid), 'WTH');
          try {
            await ctx.fs.updateDoc(ctx.fs.doc(ctx.db, COLLECTIONS.utrs, safePid), { status: '❌ Rejected (Invalid UTR)' });
            updatedDocIds.add(safePid);
          } catch (err) {
            if (markFirestoreQuotaError(err)) quotaExceeded = true;
          }
        }
        if (fsQuotaUntil <= Date.now()) {
          try {
            const cap30 = typeof ctx.fs.limit === 'function' ? [ctx.fs.limit(30)] : [];
            const qs = await ctx.fs.getDocs(ctx.fs.query(ctx.fs.collection(ctx.db, COLLECTIONS.utrs), ctx.fs.where('username', '==', uname), ...cap30));
            if (qs && !qs.empty) {
              for (const d of qs.docs) {
                if (updatedDocIds.has(d.id)) continue;
                const w = d.data();
                const t = String(w?.type || '').toLowerCase();
                if (t.includes('bonus') || t.includes('referral')) continue;
                const s = String(w?.status || '').toLowerCase();
                if (!s.includes('approved') && !s.includes('receipt') && !s.includes('activated') && !s.includes('rejected')) {
                  await ctx.fs.updateDoc(d.ref, { status: '❌ Rejected (Invalid UTR)' });
                }
              }
            }
          } catch (err) {
            markFirestoreQuotaError(err);
          }
        }
      })(),
      apiJson('/api/admin/reject-user', {
        method: 'POST',
        headers: { 'x-admin-token': getStoredAdminToken() },
        body: JSON.stringify({ username: uname, message: msg }),
      }).then((res) => {
        if (res.ok && res.data?.success) {
          expressOk = true;
          if (res.data?.user) {
            const curUsers = getLocalUsersMap();
            curUsers[uname] = res.data.user;
            saveLocalUsersMap(curUsers);
          }
        } else if (res.status === 401) {
          lastError = lastError || 'Express auth expired — re-login Admin';
        }
      }),
    ];
    if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(
        rtdbFetch(`users/${encodeURIComponent(toDocId(uname))}`, 'PATCH', {
          activated: false,
          activationStatus: 'rejected',
          rejectionMessage: msg,
        }).then((r) => { if (r.ok) rtdbOk = true; })
      );
      pendingUtrIds.forEach((pid) => {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(pid)}`, 'PATCH', { status: '❌ Rejected (Invalid UTR)' }));
      });
    }
    await Promise.allSettled(tasks);
    broadcastSyncEvent('admin_reject_user');
    const userObj = getLocalUsersMap()[uname] || { username: uname, activated: false, activationStatus: 'rejected', rejectionMessage: msg };
    return {
      ...userObj,
      ok: fsOk || expressOk || rtdbOk,
      fsOk,
      expressOk,
      rtdbOk,
      quotaExceeded,
      error: lastError,
      user: userObj,
    };
  },

  async adminSendUserMessage(uname, message) {
    const cleanUname = String(uname || '').trim();
    const cleanMsg = String(message || '').trim().slice(0, 300);
    if (!cleanUname || cleanUname === 'demo') {
      return { success: false, ok: false, message: 'Valid username required.' };
    }

    recentlyUpdatedUsers.set(cleanUname, {
      activated: Boolean(getLocalUsersMap()[cleanUname]?.activated),
      activationStatus: getLocalUsersMap()[cleanUname]?.activationStatus || 'not_submitted',
      rejectionMessage: cleanMsg,
      exp: Date.now() + 15000,
    });

    const users = getLocalUsersMap();
    if (users[cleanUname]) {
      users[cleanUname].rejectionMessage = cleanMsg;
      saveLocalUsersMap(users);
    }

    const act = pushLocalActivity(
      cleanUname,
      'admin_message',
      cleanMsg ? `Admin sent reply to @${cleanUname}: ${cleanMsg}` : `Admin cleared message for @${cleanUname}`,
      'admin',
      'info'
    );
    broadcastSyncEvent('admin_user_message');

    let fsOk = false;
    let expressOk = false;
    let rtdbOk = false;
    let quotaExceeded = fsQuotaUntil > Date.now();
    let lastError = '';

    const cfg = getActiveCloudConfig();
    const tasks = [
      fsUpsertUser(cleanUname, { rejectionMessage: cleanMsg })
        .then((ok) => { fsOk = Boolean(ok); if (fsQuotaUntil > Date.now()) quotaExceeded = true; })
        .catch((err) => {
          if (markFirestoreQuotaError(err)) quotaExceeded = true;
          lastError = err?.message || String(err || '');
        }),
      apiJson('/api/admin/user-message', {
        method: 'POST',
        headers: { 'x-admin-token': getStoredAdminToken() },
        body: JSON.stringify({ username: cleanUname, message: cleanMsg }),
      }).then((res) => {
        if (res.ok && res.data?.success) {
          expressOk = true;
          if (res.data?.user) {
            const curUsers = getLocalUsersMap();
            curUsers[cleanUname] = res.data.user;
            saveLocalUsersMap(curUsers);
          }
        } else if (res.status === 401) {
          lastError = lastError || 'Express auth expired — re-login Admin';
        }
      }),
    ];
    if (act) tasks.push(fsCreateActivity(act).catch(() => {}));
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(cleanUname))}`, 'PATCH', { rejectionMessage: cleanMsg }).then((r) => { if (r.ok) rtdbOk = true; }));
    }
    await Promise.allSettled(tasks);
    broadcastSyncEvent('admin_user_message');
    return {
      success: true,
      ok: fsOk || expressOk || rtdbOk,
      fsOk,
      expressOk,
      rtdbOk,
      quotaExceeded,
      error: lastError,
      user: getLocalUsersMap()[cleanUname] || { username: cleanUname, rejectionMessage: cleanMsg },
    };
  },

  async adminToggleUserActivation(uname, curr) {
    const next = !curr;
    return next ? this.adminApproveUserPanel(uname) : this.adminRejectUserPayment(uname);
  },

  async adminDeleteUser(uname) {
    const cleanUname = String(uname || '').trim();
    if (!cleanUname || cleanUname === 'demo') return false;
    recentlyDeletedUsers.set(cleanUname, Date.now() + 20000);
    addDeletedTombstone('users', cleanUname);
    const users = getLocalUsersMap();
    if (users[cleanUname]) {
      delete users[cleanUname];
      saveLocalUsersMap(users);
    }
    saveLocalUtrs(getLocalUtrs().filter((w) => w && w.username !== cleanUname));
    saveLocalActivityLogs(getLocalActivityLogs().filter((l) => l && l.username !== cleanUname));
    saveLocalSmsLogs(getLocalSmsLogs().filter((s) => s && s.username !== cleanUname));
    broadcastSyncEvent('admin_delete_user');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/delete-user', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
          body: JSON.stringify({ username: cleanUname }),
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        const docId = toDocId(cleanUname);
        const cap80 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(80)] : [];
        tasks.push(
          fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.users, docId)).catch(() => {}),
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.users), fsCtx.fs.where('username', '==', cleanUname), ...cap80))
            .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {}),
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('username', '==', cleanUname), ...cap80))
            .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {}),
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.activityLogs), fsCtx.fs.where('username', '==', cleanUname), ...cap80))
            .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {}),
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.smsLogs), fsCtx.fs.where('username', '==', cleanUname), ...cap80))
            .then((uSnap) => Promise.all(uSnap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {})
        );
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`users/${encodeURIComponent(toDocId(cleanUname))}`, 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();

    return true;
  },

  async adminDeleteUtr(utrId, itemHint = null) {
    const cleanId = String(utrId || itemHint?.id || '').trim();
    if (!cleanId) return false;
    const exp = Date.now() + 20000;
    recentlyDeletedUtrs.set(cleanId, exp);
    if (itemHint?.utr) recentlyDeletedUtrs.set(String(itemHint.utr), exp);
    addDeletedTombstone('utrs', [cleanId, itemHint?.utr].filter(Boolean));

    saveLocalUtrs(getLocalUtrs().filter((w) => w && w.id !== cleanId && w.utr !== cleanId));
    broadcastSyncEvent('admin_delete_utr');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/utr/delete', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
          body: JSON.stringify({ utrId: cleanId }),
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        const docId = sanitizeSafeId(cleanId, 'WTH');
        tasks.push(fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.utrs, docId)).catch(() => {}));
        const utrNum = String(itemHint?.utr || '').trim();
        if (utrNum) {
          tasks.push(
            fsCtx.fs
              .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('utr', '==', utrNum)))
              .then((snap) => Promise.all(snap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
              .catch(() => {})
          );
        }
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`utrs/${encodeURIComponent(cleanId)}`, 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminClearUtrs(mode = 'rejected') {
    const cleanMode = mode === 'all' ? 'all' : 'rejected';
    const current = getLocalUtrs();
    const exp = Date.now() + 20000;
    if (cleanMode === 'all') {
      utrsClearedGuardUntil = exp;
      markClearedTombstone('utrsClearedAt');
      current.forEach((w) => w?.id && recentlyDeletedUtrs.set(w.id, exp));
      saveLocalUtrs([]);
    } else {
      const keep = [];
      const removedIds = [];
      current.forEach((w) => {
        if (!w) return;
        if (String(w.status || '').toLowerCase().includes('rejected')) {
          if (w.id) {
            recentlyDeletedUtrs.set(w.id, exp);
            removedIds.push(w.id);
          }
        } else {
          keep.push(w);
        }
      });
      if (removedIds.length > 0) addDeletedTombstone('utrs', removedIds);
      saveLocalUtrs(keep);
    }
    broadcastSyncEvent('admin_clear_utrs');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/utr/clear', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
          body: JSON.stringify({ mode: cleanMode }),
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        const cap80 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(80)] : [];
        tasks.push(
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), ...cap80))
            .then((snap) =>
              Promise.all(
                snap.docs
                  .filter((d) => {
                    if (cleanMode === 'all') return true;
                    const s = String(d.data()?.status || '').toLowerCase();
                    return s.includes('rejected');
                  })
                  .map((d) => fsCtx.fs.deleteDoc(d.ref))
              )
            )
            .catch(() => {})
        );
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl && cleanMode === 'all') {
        tasks.push(rtdbFetch('utrs', 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminDeleteActivityLog(logId) {
    const cleanId = String(logId || '').trim();
    if (!cleanId) return false;
    recentlyDeletedLogs.set(cleanId, Date.now() + 20000);
    addDeletedTombstone('logs', cleanId);
    saveLocalActivityLogs(getLocalActivityLogs().filter((l) => l && l.id !== cleanId));
    broadcastSyncEvent('admin_delete_log');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/activity/delete', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
          body: JSON.stringify({ logId: cleanId }),
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        tasks.push(fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.activityLogs, cleanId)).catch(() => {}));
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`activityLogs/${encodeURIComponent(cleanId)}`, 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminClearLogs() {
    logsClearedGuardUntil = Date.now() + 20000;
    markClearedTombstone('logsClearedAt');
    saveLocalActivityLogs([]);
    broadcastSyncEvent('admin_clear_logs');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/clear-logs', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        const cap80 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(80)] : [];
        tasks.push(
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.activityLogs), ...cap80))
            .then((snap) => Promise.all(snap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {})
        );
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch('activityLogs', 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminDeleteSmsLog(smsId) {
    const cleanId = String(smsId || '').trim();
    if (!cleanId) return false;
    recentlyDeletedSms.set(cleanId, Date.now() + 20000);
    addDeletedTombstone('sms', cleanId);
    saveLocalSmsLogs(getLocalSmsLogs().filter((s) => s && s.id !== cleanId));
    broadcastSyncEvent('admin_delete_sms');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/sms/delete', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
          body: JSON.stringify({ smsId: cleanId }),
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        tasks.push(fsCtx.fs.deleteDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.smsLogs, cleanId)).catch(() => {}));
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch(`smsLogs/${encodeURIComponent(cleanId)}`, 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async adminClearSmsLogs() {
    smsClearedGuardUntil = Date.now() + 20000;
    markClearedTombstone('smsClearedAt');
    saveLocalSmsLogs([]);
    broadcastSyncEvent('admin_clear_sms');

    void (async () => {
      const fsCtx = firestoreContext || (await getFirestoreContext());
      const cfg = getActiveCloudConfig();
      const tasks = [
        apiJson('/api/admin/clear-sms', {
          method: 'POST',
          headers: { 'x-admin-token': getStoredAdminToken() },
        }),
      ];
      if (fsCtx && fsQuotaUntil <= Date.now()) {
        const cap80 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(80)] : [];
        tasks.push(
          fsCtx.fs
            .getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.smsLogs), ...cap80))
            .then((snap) => Promise.all(snap.docs.map((d) => fsCtx.fs.deleteDoc(d.ref))))
            .catch(() => {})
        );
      }
      if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
        tasks.push(rtdbFetch('smsLogs', 'DELETE'));
      }
      await Promise.allSettled(tasks);
    })();
    return true;
  },

  async importDatabaseJson(payload) {
    if (!payload || typeof payload !== 'object') return { ok: false, usersCount: 0, utrsCount: 0 };
    if (payload.users && typeof payload.users === 'object') {
      saveLocalUsersMap({ ...getLocalUsersMap(), ...payload.users });
    }
    const incomingUtrs = Array.isArray(payload.withdrawals)
      ? payload.withdrawals
      : Array.isArray(payload.utrs)
      ? payload.utrs
      : null;
    if (incomingUtrs) {
      const byId = new Map();
      [...getLocalUtrs(), ...incomingUtrs].forEach((u) => {
        if (u && u.id) byId.set(u.id, u);
      });
      saveLocalUtrs(Array.from(byId.values()));
    }
    if (Array.isArray(payload.activityLogs)) {
      const byId = new Map();
      [...getLocalActivityLogs(), ...payload.activityLogs].forEach((l) => {
        if (l && l.id) byId.set(l.id, l);
      });
      saveLocalActivityLogs(Array.from(byId.values()));
    }
    if (Array.isArray(payload.smsLogs)) {
      const byId = new Map();
      [...getLocalSmsLogs(), ...payload.smsLogs].forEach((s) => {
        if (s && s.id) byId.set(s.id, s);
      });
      saveLocalSmsLogs(Array.from(byId.values()));
    }
    await syncAllToRtdbIfConfigured();
    broadcastSyncEvent('json_import');
    return { ok: true, ...getLocalCacheCounts() };
  },

  async refreshUserActivationState(uname, options = {}) {
    const cleanUname = String(uname || '').trim();
    if (!cleanUname || cleanUname === 'demo') return { ok: false, user: null, utrs: [] };
    if (options && options.bypassQuotaCooldown !== false) {
      setFsQuotaCooldown(0);
    }

    let remoteUser = null;
    let remoteUtrs = null;
    const localRec = findLocalUser(cleanUname);
    const candidateDocId = toDocId(localRec?.docId || cleanUname);
    const activeCfg = getActiveCloudConfig();

    if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
      const [uRes, utrRes] = await Promise.allSettled([
        rtdbFetch(`users/${encodeURIComponent(candidateDocId)}`, 'GET'),
        rtdbFetch('utrs', 'GET'),
      ]);
      if (uRes.status === 'fulfilled' && uRes.value?.ok && uRes.value.data) {
        remoteUser = uRes.value.data;
      }
      if (utrRes.status === 'fulfilled' && utrRes.value?.ok && utrRes.value.data && typeof utrRes.value.data === 'object') {
        remoteUtrs = Object.values(utrRes.value.data).filter((w) => w && w.username === cleanUname);
      }
    } else {
      const fsCtx = await getFirestoreContext();
      if (fsCtx) {
        try {
          const cap50 = typeof fsCtx.fs.limit === 'function' ? [fsCtx.fs.limit(50)] : [];
          const [uSnap, utrSnap] = await Promise.allSettled([
            fsCtx.fs.getDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.users, candidateDocId)),
            fsCtx.fs.getDocs(fsCtx.fs.query(fsCtx.fs.collection(fsCtx.db, COLLECTIONS.utrs), fsCtx.fs.where('username', '==', cleanUname), ...cap50)),
          ]);
          if (uSnap.status === 'fulfilled' && uSnap.value?.exists()) {
            remoteUser = uSnap.value.data();
          } else {
            remoteUser = await fsFindUser(cleanUname, false);
          }
          if (utrSnap.status === 'fulfilled' && utrSnap.value) {
            remoteUtrs = utrSnap.value.docs.map((d) => d.data()).filter(Boolean);
          }
        } catch (err) {
          markFirestoreQuotaError(err);
        }
      }
    }

    if (!remoteUser && (await isExpressBackendAvailable())) {
      const res = await apiJson(`/api/users/profile/${encodeURIComponent(cleanUname)}`);
      if (res.ok && res.data?.success) {
        remoteUser = res.data.user || null;
        if (Array.isArray(res.data.utrs)) remoteUtrs = res.data.utrs;
      }
    }

    if (remoteUser) {
      const users = getLocalUsersMap();
      users[cleanUname] = { ...(users[cleanUname] || {}), ...remoteUser };
      saveLocalUsersMap(users);
      syncUserStatsToLocalKeys(users[cleanUname]);
    }
    if (Array.isArray(remoteUtrs)) {
      const byId = new Map();
      const others = getLocalUtrs().filter((w) => w && w.username !== cleanUname);
      remoteUtrs.forEach((w) => {
        if (w && w.id) byId.set(w.id, w);
      });
      const sortedMine = Array.from(byId.values()).sort(
        (a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime()
      );
      saveLocalUtrs([...sortedMine, ...others]);
    }

    broadcastSyncEvent('manual_user_refresh');
    return {
      ok: Boolean(remoteUser || Array.isArray(remoteUtrs)),
      user: findLocalUser(cleanUname),
      utrs: getLocalUtrs().filter((w) => w && w.username === cleanUname),
    };
  },

  getCurrentAppVersion() {
    return getCurrentAppVersionInfo();
  },

  getCachedAppUpdateConfig() {
    return getLocalAppUpdateConfig();
  },

  async getAppUpdateConfig(options = {}) {
    if (options && options.bypassCooldown) {
      setFsQuotaCooldown(0);
    }
    const curVer = getCurrentAppVersionInfo();
    const defaultCfg = {
      id: APP_UPDATE_DOC_ID,
      minRequiredCode: curVer.versionCode,
      latestVersionName: curVer.versionName,
      apkDownloadUrl: curVer.defaultApkUrl,
      releaseNotes: 'A new update is available. Please download and install the latest version to continue.',
      forceUpdate: false,
      updatedAt: '',
    };

    const fetchManifestCandidate = async (url) => {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 2800) : null;
        const sep = url.includes('?') ? '&' : '?';
        const res = await fetch(`${url}${sep}_t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (timer) clearTimeout(timer);
        if (!res.ok) return null;
        const data = await res.json();
        return data && typeof data === 'object' ? sanitizeAppUpdateConfig(data) : null;
      } catch {
        return null;
      }
    };

    const isNativeRuntime =
      typeof window !== 'undefined' &&
      (window.location.protocol === 'capacitor:' ||
        window.location.protocol === 'file:' ||
        window.location.protocol === 'ionic:' ||
        Boolean(window.Capacitor?.isNativePlatform?.()));

    const manifestPromise = isNativeRuntime
      ? fetchManifestCandidate('https://wecare78.github.io/ACCOUNTFUNDS.P/app-version.json')
      : fetchManifestCandidate('./app-version.json');

    let cloudCfg = null;
    const activeCfg = getActiveCloudConfig();
    if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
      const r = await rtdbFetch(`appConfig/${APP_UPDATE_DOC_ID}`, 'GET');
      if (r.ok && r.data) {
        cloudCfg = sanitizeAppUpdateConfig(r.data);
      }
    }

    if (!cloudCfg && fsQuotaUntil <= Date.now()) {
      const fsCtx = await getFirestoreContext();
      if (fsCtx) {
        try {
          const snap = await fsCtx.fs.getDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.config, APP_UPDATE_DOC_ID));
          if (snap && snap.exists()) {
            setFsQuotaCooldown(0);
            cloudCfg = sanitizeAppUpdateConfig(snap.data());
          }
        } catch (err) {
          markFirestoreQuotaError(err);
        }
      }
    }

    if (!cloudCfg && (await isExpressBackendAvailable())) {
      const res = await apiJson('/api/app/update-config');
      if (res.ok && res.data?.config) {
        cloudCfg = sanitizeAppUpdateConfig(res.data.config);
      }
    }

    const remoteManifest = await manifestPromise;
    let chosen = null;
    if (cloudCfg && remoteManifest) {
      const cloudTs = new Date(cloudCfg.updatedAt || 0).getTime() || 0;
      const manTs = new Date(remoteManifest.updatedAt || 0).getTime() || 0;
      // Admin cloud config wins whenever saved at or after the release manifest (allows disabling lock or bumping higher);
      // otherwise newer remote manifest wins so old builds lock immediately upon deploy.
      chosen = cloudTs >= manTs ? cloudCfg : remoteManifest;
    } else {
      chosen = cloudCfg || remoteManifest || getLocalAppUpdateConfig() || defaultCfg;
    }

    return saveLocalAppUpdateConfig(chosen);
  },

  subscribeAppUpdateConfig(cb) {
    if (typeof cb !== 'function') return () => {};
    let stopped = false;
    let unsubFs = null;
    let sseHandler = null;
    let rtdbTimer = null;
    let retryTimer = null;
    let focusHandler = null;
    let visibilityHandler = null;
    let onlineHandler = null;
    let lastCheckAt = 0;
    let lastFp = '';

    const emitIfChanged = (rawCfg) => {
      if (stopped || !rawCfg) return;
      const clean = saveLocalAppUpdateConfig(rawCfg);
      const fp = `${clean.forceUpdate ? 1 : 0}|${clean.minRequiredCode}|${clean.latestVersionName}|${clean.apkDownloadUrl}|${clean.releaseNotes}|${clean.updatedAt}`;
      if (fp === lastFp) return;
      lastFp = fp;
      cb(clean);
    };

    const cached = getLocalAppUpdateConfig();
    if (cached) emitIfChanged(cached);

    const onLocalEvt = () => {
      const latest = getLocalAppUpdateConfig();
      if (latest) emitIfChanged(latest);
    };
    localListeners.add(onLocalEvt);

    const checkNow = async (force = false) => {
      if (stopped) return;
      const now = Date.now();
      if (!force && now - lastCheckAt < 5000) return;
      lastCheckAt = now;
      const fresh = await store.getAppUpdateConfig();
      if (!stopped && fresh) emitIfChanged(fresh);
    };

    const attachFirestoreWatcher = async () => {
      if (stopped || unsubFs) return;
      if (fsQuotaUntil > Date.now()) {
        if (!retryTimer) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!stopped) void attachFirestoreWatcher();
          }, Math.max(20000, Math.min(5 * 60 * 1000, fsQuotaUntil - Date.now() + 1500)));
        }
        return;
      }
      const ctx = await getFirestoreContext();
      if (!stopped && ctx) {
        const docRef = ctx.fs.doc(ctx.db, COLLECTIONS.config, APP_UPDATE_DOC_ID);
        unsubFs = ctx.fs.onSnapshot(
          docRef,
          (snap) => {
            if (stopped || !snap || !snap.exists()) return;
            const fromCache = Boolean(snap?.metadata?.fromCache);
            if (!fromCache) setFsQuotaCooldown(0);
            emitIfChanged(snap.data());
          },
          (err) => {
            if (typeof unsubFs === 'function') {
              try { unsubFs(); } catch {}
              unsubFs = null;
            }
            markFirestoreQuotaError(err);
          }
        );
      }
    };

    const setup = async () => {
      const activeCfg = getActiveCloudConfig();
      if (activeCfg.mode === 'rtdb' && activeCfg.rtdbUrl) {
        const pullRtdb = async () => {
          if (stopped) return;
          const r = await rtdbFetch(`appConfig/${APP_UPDATE_DOC_ID}`, 'GET');
          if (!stopped && r.ok && r.data) emitIfChanged(r.data);
        };
        void pullRtdb();
        rtdbTimer = setInterval(pullRtdb, 30000);
      } else {
        void attachFirestoreWatcher();
      }

      if (await isExpressBackendAvailable()) {
        const pullExpress = async () => {
          if (stopped || backendAvailable !== true) return;
          const res = await apiJson('/api/app/update-config');
          if (!stopped && res.ok && res.data?.config) emitIfChanged(res.data.config);
        };
        void pullExpress();
        sseHandler = (detail) => {
          if (!detail?.type || detail.type === 'admin_app_update') void pullExpress();
        };
        sseListeners.add(sseHandler);
      }

      void checkNow(true);

      if (typeof window !== 'undefined') {
        focusHandler = () => {
          if (!stopped) void checkNow(false);
        };
        onlineHandler = () => {
          if (!stopped) {
            if (fsQuotaUntil <= Date.now()) void attachFirestoreWatcher();
            void checkNow(true);
          }
        };
        window.addEventListener('focus', focusHandler);
        window.addEventListener('online', onlineHandler);
      }
      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (!stopped && !document.hidden) void checkNow(false);
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }
    };

    void setup();

    return () => {
      stopped = true;
      localListeners.delete(onLocalEvt);
      if (sseHandler) sseListeners.delete(sseHandler);
      if (focusHandler && typeof window !== 'undefined') window.removeEventListener('focus', focusHandler);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
      if (typeof unsubFs === 'function') unsubFs();
      if (rtdbTimer) clearInterval(rtdbTimer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  },

  async adminSaveAppUpdateConfig(payload) {
    const clean = saveLocalAppUpdateConfig({
      ...(payload || {}),
      id: APP_UPDATE_DOC_ID,
      updatedAt: new Date().toISOString().slice(0, 64),
    });
    broadcastSyncEvent('app_update_config');

    let fsOk = false;
    let expressOk = false;
    let rtdbOk = false;
    let quotaExceeded = false;
    let lastError = '';

    const tasks = [];
    const fsCtx = await getFirestoreContext();
    if (fsCtx) {
      tasks.push(
        fsCtx.fs
          .setDoc(fsCtx.fs.doc(fsCtx.db, COLLECTIONS.config, APP_UPDATE_DOC_ID), clean)
          .then(() => {
            fsOk = true;
            setFsQuotaCooldown(0);
          })
          .catch((err) => {
            if (markFirestoreQuotaError(err)) quotaExceeded = true;
            lastError = err?.message || String(err || '');
            console.error('Firestore adminSaveAppUpdateConfig error:', err);
          })
      );
    }

    tasks.push(
      apiJson('/api/admin/app-update', {
        method: 'POST',
        headers: { 'x-admin-token': getStoredAdminToken() },
        body: JSON.stringify(clean),
      }).then((res) => {
        if (res.ok && res.data?.success) expressOk = true;
        else if (res.status === 401) lastError = lastError || 'Express auth expired — re-login Admin';
      })
    );

    const cfg = getActiveCloudConfig();
    if (cfg.mode === 'rtdb' && cfg.rtdbUrl) {
      tasks.push(
        rtdbFetch(`appConfig/${APP_UPDATE_DOC_ID}`, 'PUT', clean).then((r) => {
          if (r.ok) rtdbOk = true;
        })
      );
    }

    await Promise.allSettled(tasks);
    broadcastSyncEvent('app_update_config');
    return {
      ok: fsOk || expressOk || rtdbOk,
      fsOk,
      expressOk,
      rtdbOk,
      quotaExceeded,
      error: lastError,
      config: clean,
    };
  },
};

if (typeof window !== 'undefined') {
  window.FirebaseStore = store;
  window.dispatchEvent(new CustomEvent('firebase-store-ready', { detail: store }));
}

export default store;
