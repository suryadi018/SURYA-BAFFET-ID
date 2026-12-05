import { initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface TradeItem {
  id: string;
  date: string;
  pair: string;
  direction: 'Buy' | 'Sell';
  lot: number;
  entry: number;
  sl: number;
  tp: number;
  pl: number;
  tag: string;
  emotion: string;
  notes: string;
  createdAt?: string;
}

export interface TargetSettings {
  dailyTarget: number;
  monthlyTarget: number;
}

export interface AuthUserInfo {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

function sanitizeId(raw: unknown): string {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned || `tr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function clampNum(raw: unknown, min: number, max: number, fallback = 0): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeDate(raw: unknown): string {
  const s = String(raw || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return new Date().toISOString().slice(0, 10);
}

function sanitizeTradePayload(raw: Partial<TradeItem>, uid: string) {
  const id = sanitizeId(raw.id);
  const pair = String(raw.pair || 'XAUUSD').trim().toUpperCase().slice(0, 32) || 'XAUUSD';
  const direction: 'Buy' | 'Sell' =
    String(raw.direction || '').toLowerCase() === 'sell' ? 'Sell' : 'Buy';
  return {
    id,
    uid: sanitizeId(uid),
    date: sanitizeDate(raw.date),
    pair,
    direction,
    lot: clampNum(raw.lot, 0, 100000, 0.01),
    entry: clampNum(raw.entry, 0, 1000000000, 0),
    sl: clampNum(raw.sl, 0, 1000000000, 0),
    tp: clampNum(raw.tp, 0, 1000000000, 0),
    pl: clampNum(raw.pl, -1000000000, 1000000000, 0),
    tag: String(raw.tag || '').trim().slice(0, 60),
    emotion: String(raw.emotion || '').trim().slice(0, 60),
    notes: String(raw.notes || '').trim().slice(0, 2000),
  };
}

const existingTradeIds = new Set<string>();

async function ensureUserProfile(
  user: User,
  fallbackTargets: TargetSettings
): Promise<TargetSettings> {
  const uid = sanitizeId(user.uid);
  const profilePath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, profilePath);
  }

  const email = String(user.email || '').trim().slice(0, 254);
  const displayName = String(user.displayName || email.split('@')[0] || 'Trader')
    .trim()
    .slice(0, 120);
  const photoURL = String(user.photoURL || '').trim().slice(0, 500);

  if (!snap.exists()) {
    const dailyTarget = clampNum(fallbackTargets.dailyTarget, 0, 100000000, 100);
    const monthlyTarget = clampNum(fallbackTargets.monthlyTarget, 0, 1000000000, 1500);
    const payload: Record<string, unknown> = {
      uid,
      email,
      displayName,
      dailyTarget,
      monthlyTarget,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (photoURL) {
      payload.photoURL = photoURL;
    }
    try {
      await setDoc(ref, payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, profilePath);
    }
    return { dailyTarget, monthlyTarget };
  }

  const data = snap.data() as Record<string, unknown>;
  const existingDaily = clampNum(data.dailyTarget, 0, 100000000, fallbackTargets.dailyTarget);
  const existingMonthly = clampNum(
    data.monthlyTarget,
    0,
    1000000000,
    fallbackTargets.monthlyTarget
  );

  if (
    data.email !== email ||
    data.displayName !== displayName ||
    (photoURL && data.photoURL !== photoURL)
  ) {
    const updatePayload: Record<string, unknown> = {
      email,
      displayName,
      updatedAt: serverTimestamp(),
    };
    if (photoURL) {
      updatePayload.photoURL = photoURL;
    }
    try {
      await updateDoc(ref, updatePayload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, profilePath);
    }
  }

  return {
    dailyTarget: existingDaily,
    monthlyTarget: existingMonthly,
  };
}

async function saveTargets(targets: TargetSettings): Promise<TargetSettings> {
  const user = auth.currentUser;
  const dailyTarget = clampNum(targets.dailyTarget, 0, 100000000, 100);
  const monthlyTarget = clampNum(targets.monthlyTarget, 0, 1000000000, 1500);
  if (!user) {
    return { dailyTarget, monthlyTarget };
  }

  const uid = sanitizeId(user.uid);
  const profilePath = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      dailyTarget,
      monthlyTarget,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, profilePath);
  }
  return { dailyTarget, monthlyTarget };
}

function subscribeTrades(
  uidRaw: string,
  onTrades: (trades: TradeItem[]) => void,
  onError: (err: Error) => void
): () => void {
  const uid = sanitizeId(uidRaw);
  const path = `users/${uid}/trades`;
  const q = query(collection(db, 'users', uid, 'trades'), where('uid', '==', uid), limit(500));

  return onSnapshot(
    q,
    (snapshot) => {
      existingTradeIds.clear();
      const list: TradeItem[] = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const id = sanitizeId(d.id || docSnap.id);
        existingTradeIds.add(id);
        const createdAtTs = d.createdAt;
        const createdAtIso =
          createdAtTs instanceof Timestamp
            ? createdAtTs.toDate().toISOString()
            : new Date().toISOString();
        list.push({
          id,
          date: sanitizeDate(d.date),
          pair: String(d.pair || 'XAUUSD'),
          direction: String(d.direction) === 'Sell' ? 'Sell' : 'Buy',
          lot: Number(d.lot) || 0,
          entry: Number(d.entry) || 0,
          sl: Number(d.sl) || 0,
          tp: Number(d.tp) || 0,
          pl: Number(d.pl) || 0,
          tag: String(d.tag || ''),
          emotion: String(d.emotion || ''),
          notes: String(d.notes || ''),
          createdAt: createdAtIso,
        });
      });

      list.sort((a, b) => {
        const cmp = String(b.date).localeCompare(String(a.date));
        if (cmp !== 0) return cmp;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
      onTrades(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

async function saveTrade(rawTrade: Partial<TradeItem>): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Belum login akun Google.');
  const uid = sanitizeId(user.uid);
  const clean = sanitizeTradePayload(rawTrade, uid);
  const path = `users/${uid}/trades/${clean.id}`;
  const ref = doc(db, 'users', uid, 'trades', clean.id);

  let alreadyExists = existingTradeIds.has(clean.id);
  if (!alreadyExists) {
    try {
      const snap = await getDoc(ref);
      alreadyExists = snap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  }

  if (alreadyExists) {
    try {
      await updateDoc(ref, {
        date: clean.date,
        pair: clean.pair,
        direction: clean.direction,
        lot: clean.lot,
        entry: clean.entry,
        sl: clean.sl,
        tp: clean.tp,
        pl: clean.pl,
        tag: clean.tag,
        emotion: clean.emotion,
        notes: clean.notes,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  } else {
    try {
      await setDoc(ref, {
        ...clean,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      existingTradeIds.add(clean.id);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  return clean.id;
}

async function deleteTrade(rawTradeId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const uid = sanitizeId(user.uid);
  const tradeId = sanitizeId(rawTradeId);
  const path = `users/${uid}/trades/${tradeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'trades', tradeId));
    existingTradeIds.delete(tradeId);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

async function batchImportTrades(trades: Array<Partial<TradeItem>>): Promise<number> {
  const user = auth.currentUser;
  if (!user || !Array.isArray(trades) || trades.length === 0) return 0;
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}/trades`;

  let existingSnap;
  try {
    existingSnap = await getDocs(
      query(collection(db, 'users', uid, 'trades'), where('uid', '==', uid), limit(500))
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }

  const existingIds = new Set<string>();
  existingSnap.forEach((d) => existingIds.add(d.id));

  let importedCount = 0;
  const CHUNK = 350;
  for (let i = 0; i < trades.length; i += CHUNK) {
    const slice = trades.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const item of slice) {
      const clean = sanitizeTradePayload(item, uid);
      const ref = doc(db, 'users', uid, 'trades', clean.id);
      if (existingIds.has(clean.id)) {
        batch.update(ref, {
          date: clean.date,
          pair: clean.pair,
          direction: clean.direction,
          lot: clean.lot,
          entry: clean.entry,
          sl: clean.sl,
          tp: clean.tp,
          pl: clean.pl,
          tag: clean.tag,
          emotion: clean.emotion,
          notes: clean.notes,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          ...clean,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        existingIds.add(clean.id);
      }
      importedCount += 1;
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }
  return importedCount;
}

async function clearAllTrades(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}/trades`;
  let snap;
  try {
    snap = await getDocs(
      query(collection(db, 'users', uid, 'trades'), where('uid', '==', uid), limit(500))
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
  const docs = snap.docs;
  const CHUNK = 350;
  for (let i = 0; i < docs.length; i += CHUNK) {
    const batch = writeBatch(db);
    docs.slice(i, i + CHUNK).forEach((d) => batch.delete(d.ref));
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
  existingTradeIds.clear();
}

function formatFirebaseAuthError(err: unknown): Error & {
  code?: string;
  hostname?: string;
  hint?: string;
} {
  const rawObj = err as { code?: unknown; message?: unknown } | null;
  const rawMsg = rawObj && typeof rawObj.message === 'string' ? rawObj.message : String(err);
  const rawCode =
    rawObj && typeof rawObj.code === 'string'
      ? rawObj.code
      : (rawMsg.match(/auth\/[a-z0-9-]+/i)?.[0] ?? '');
  const hostname =
    typeof window !== 'undefined' && window.location ? window.location.hostname : '';

  let message = rawMsg;
  let hint = '';

  if (rawCode === 'auth/unauthorized-domain') {
    message = `Domain "${hostname}" belum terdaftar di Firebase Authorized Domains.`;
    hint = `Buka Firebase Console (${firebaseConfig.projectId}) → Authentication → Settings → Authorized domains → Add domain, lalu masukkan "${hostname}".`;
  } else if (rawCode === 'auth/popup-blocked') {
    message = 'Popup login Google diblokir oleh browser atau iframe.';
    hint =
      'Izinkan popup untuk situs ini di pengaturan browser, atau klik "Buka Aplikasi di Tab Penuh" lalu coba masuk lagi.';
  } else if (rawCode === 'auth/popup-closed-by-user') {
    message = 'Jendela login Google ditutup sebelum proses selesai.';
  } else if (rawCode === 'auth/cancelled-popup-request') {
    message = 'Permintaan popup sebelumnya dibatalkan karena klik ganda.';
  } else if (rawCode === 'auth/operation-not-allowed') {
    message = 'Login Google belum diaktifkan di proyek Firebase Anda.';
    hint = `Aktifkan provider Google di Firebase Console (${firebaseConfig.projectId}) → Authentication → Sign-in method.`;
  } else if (rawCode === 'auth/network-request-failed') {
    message = 'Koneksi ke server Google/Firebase terputus atau terblokir.';
    hint = 'Periksa koneksi internet / matikan AdBlocker atau VPN yang memblokir googleapis.com.';
  } else if (
    rawCode === 'auth/internal-error' ||
    rawCode === 'auth/web-storage-unsupported' ||
    rawCode === 'auth/operation-not-supported-in-this-environment'
  ) {
    message = `Browser atau mode iframe memblokir sesi popup Firebase (${rawCode}).`;
    hint =
      'Coba buka aplikasi langsung di tab browser baru (bukan di dalam iframe preview) atau aktifkan cookie pihak ketiga sementara.';
  }

  const out = new Error(message) as Error & {
    code?: string;
    hostname?: string;
    hint?: string;
  };
  out.code = rawCode || 'auth/unknown';
  out.hostname = hostname;
  out.hint = hint;
  return out;
}

async function signInWithGoogle(): Promise<AuthUserInfo> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider, browserPopupRedirectResolver);
    return {
      uid: cred.user.uid,
      email: cred.user.email || '',
      displayName: cred.user.displayName || cred.user.email || 'Trader',
      photoURL: cred.user.photoURL || '',
    };
  } catch (err) {
    throw formatFirebaseAuthError(err);
  }
}

async function signOutGoogle(): Promise<void> {
  existingTradeIds.clear();
  await signOut(auth);
}

export interface SBFirebaseBridge {
  onAuthChange: (
    cb: (userInfo: AuthUserInfo | null, rawUser: User | null) => void
  ) => () => void;
  ensureUserProfile: (rawUser: User, fallbackTargets: TargetSettings) => Promise<TargetSettings>;
  saveTargets: (targets: TargetSettings) => Promise<TargetSettings>;
  subscribeTrades: (
    uid: string,
    onTrades: (trades: TradeItem[]) => void,
    onError: (err: Error) => void
  ) => () => void;
  saveTrade: (trade: Partial<TradeItem>) => Promise<string>;
  deleteTrade: (tradeId: string) => Promise<void>;
  batchImportTrades: (trades: Array<Partial<TradeItem>>) => Promise<number>;
  clearAllTrades: () => Promise<void>;
  signInWithGoogle: () => Promise<AuthUserInfo>;
  signOutGoogle: () => Promise<void>;
  getCurrentUser: () => AuthUserInfo | null;
}

const bridge: SBFirebaseBridge = {
  onAuthChange(cb) {
    return onAuthStateChanged(auth, (user) => {
      if (!user) {
        cb(null, null);
        return;
      }
      cb(
        {
          uid: user.uid,
          email: user.email || '',
          displayName: user.displayName || user.email || 'Trader',
          photoURL: user.photoURL || '',
        },
        user
      );
    });
  },
  ensureUserProfile,
  saveTargets,
  subscribeTrades,
  saveTrade,
  deleteTrade,
  batchImportTrades,
  clearAllTrades,
  signInWithGoogle,
  signOutGoogle,
  getCurrentUser() {
    const user = auth.currentUser;
    if (!user) return null;
    return {
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || user.email || 'Trader',
      photoURL: user.photoURL || '',
    };
  },
};

declare global {
  interface Window {
    SBFirebase?: SBFirebaseBridge;
  }
}

window.SBFirebase = bridge;
window.dispatchEvent(new CustomEvent('sb-firebase-ready'));
