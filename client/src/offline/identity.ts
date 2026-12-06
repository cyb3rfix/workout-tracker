import type { User } from '../api/types';
import { get, openDatabase, req, transact } from './idb';

/*
 * Device-wide state, outside any account's database ("wt-global"):
 *
 *   identity       the last user the server confirmed signed in on this browser, so the app can open
 *                  offline. It is a copy of the public profile only — never a password, token or hash;
 *                  the session itself stays in the httpOnly cookie, which JavaScript cannot read.
 *   logoutPending  the user signed out while offline; the server session is ended on the next connection
 *                  before anything else is trusted.
 *
 * Only USER accounts are cached: the admin area never works offline.
 */

const NAME = 'wt-global';
/** How long a confirmed sign-in keeps opening the app without reaching the server. */
export const OFFLINE_IDENTITY_DAYS = 30;

interface Identity {
  key: 'identity';
  user: User;
  verifiedAt: string;
}
interface Flag {
  key: 'logoutPending';
  value: boolean;
}

let dbPromise: Promise<IDBDatabase> | null = null;
function db() {
  dbPromise ??= openDatabase(NAME, 1, (d, old) => {
    if (old < 1) d.createObjectStore('kv', { keyPath: 'key' });
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

/** Storage problems (private mode, blocked storage) must never break signing in: they only disable offline use. */
async function safe<T>(fallback: T, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    console.warn('Offline identity unavailable', err);
    return fallback;
  }
}

export const saveIdentity = (user: User) =>
  safe(undefined, async () => {
    if (user.role !== 'USER') return clearIdentity();
    const value: Identity = { key: 'identity', user, verifiedAt: new Date().toISOString() };
    await transact(await db(), ['kv'], 'readwrite', (tx) => req(tx.objectStore('kv').put(value)).then(() => undefined));
  });

export const clearIdentity = () =>
  safe(undefined, async () => {
    await transact(await db(), ['kv'], 'readwrite', (tx) => req(tx.objectStore('kv').delete('identity')).then(() => undefined));
  });

/** The cached identity, if it is recent enough to open the app without the server. */
export const offlineIdentity = () =>
  safe<User | null>(null, async () => {
    const value = await transact(await db(), ['kv'], 'readonly', (tx) => get<Identity>(tx, 'kv', 'identity'));
    if (!value || value.user.role !== 'USER') return null;
    const age = Date.now() - Date.parse(value.verifiedAt);
    return age >= 0 && age < OFFLINE_IDENTITY_DAYS * 86_400_000 ? value.user : null;
  });

export const cachedIdentityId = () =>
  safe<string | null>(null, async () => {
    const value = await transact(await db(), ['kv'], 'readonly', (tx) => get<Identity>(tx, 'kv', 'identity'));
    return value?.user.id ?? null;
  });

export const setLogoutPending = (value: boolean) =>
  safe(undefined, async () => {
    const flag: Flag = { key: 'logoutPending', value };
    await transact(await db(), ['kv'], 'readwrite', (tx) => req(tx.objectStore('kv').put(flag)).then(() => undefined));
  });

export const isLogoutPending = () =>
  safe(false, async () => {
    const flag = await transact(await db(), ['kv'], 'readonly', (tx) => get<Flag>(tx, 'kv', 'logoutPending'));
    return flag?.value === true;
  });
