/**
 * A minimal promise layer over IndexedDB (no dependency). Every write the app makes goes through
 * `transact`, which resolves only after the transaction has *committed*: once it resolves, the data
 * survives a reload, a crash or the browser being closed.
 */

export class StorageError extends Error {
  constructor(
    public code: 'STORAGE_FULL' | 'STORAGE_UNAVAILABLE' | 'STORAGE_ERROR',
    message: string,
  ) {
    super(message);
  }
}

function wrapError(err: unknown): StorageError {
  const e = err as DOMException | null;
  if (e?.name === 'QuotaExceededError') return new StorageError('STORAGE_FULL', 'This device is out of storage space for the app');
  if (e?.name === 'InvalidStateError' || e?.name === 'SecurityError') return new StorageError('STORAGE_UNAVAILABLE', e.message);
  return new StorageError('STORAGE_ERROR', e?.message ?? 'Storage error');
}

export const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(wrapError(r.error));
  });

export type Upgrade = (db: IDBDatabase, oldVersion: number, tx: IDBTransaction) => void;

export function openDatabase(name: string, version: number, upgrade: Upgrade): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let r: IDBOpenDBRequest;
    try {
      r = indexedDB.open(name, version);
    } catch (err) {
      reject(wrapError(err));
      return;
    }
    r.onupgradeneeded = (ev) => upgrade(r.result, ev.oldVersion, r.transaction!);
    r.onsuccess = () => {
      const db = r.result;
      // Another tab opened a newer schema: let it upgrade, this tab reloads into the new version.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    r.onerror = () => reject(wrapError(r.error));
    r.onblocked = () => reject(new StorageError('STORAGE_UNAVAILABLE', 'The app is open in another tab with an older version; close it and reload'));
  });
}

/**
 * Runs `work` in one transaction and resolves with its result after the commit. Requests made inside
 * `work` must be issued synchronously or chained with `.then` on `req(...)` without awaiting anything else
 * (IndexedDB transactions close as soon as no request is pending).
 */
export function transact<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T> | T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, mode, { durability: 'strict' });
    } catch (err) {
      reject(wrapError(err));
      return;
    }
    let result: T;
    let failed: unknown = null;
    tx.oncomplete = () => (failed ? reject(failed) : resolve(result));
    tx.onerror = () => reject(wrapError(tx.error));
    tx.onabort = () => reject(failed ?? wrapError(tx.error));
    Promise.resolve()
      .then(() => work(tx))
      .then(
        (r) => {
          result = r;
        },
        (err) => {
          failed = err;
          try {
            tx.abort();
          } catch {
            /* already finished */
          }
        },
      );
  });
}

export const getAll = <T>(tx: IDBTransaction, store: string) => req(tx.objectStore(store).getAll() as IDBRequest<T[]>);
export const get = <T>(tx: IDBTransaction, store: string, key: IDBValidKey) => req(tx.objectStore(store).get(key) as IDBRequest<T | undefined>);

export function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(wrapError(r.error));
    // Another tab still has it open; it will be deleted once that tab lets go.
    r.onblocked = () => resolve();
  });
}
