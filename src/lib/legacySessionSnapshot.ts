import type { AssetRecord, EditRecord, FolderRecord, SessionRecord } from "../types/session";

export const SESSION_DB_NAME = "photo-overlay-sessions";
const stores = ["sessions", "assets", "edits", "folders"] as const;

export interface IndexedDbMigrationSnapshot {
  sessions: SessionRecord[];
  assets: AssetRecord[];
  edits: EditRecord[];
  folders: FolderRecord[];
}

function openLegacy(idb: IDBFactory, dbName: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    let absent = false;
    const request = idb.open(dbName);
    // Opening a missing database must not create a new legacy store.
    request.onupgradeneeded = () => { absent = true; request.transaction?.abort(); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => absent ? resolve(null) : reject(request.error ?? new Error("Không mở được dữ liệu phiên cũ."));
  });
}

export async function hasLegacySessionDatabase(idb: IDBFactory | undefined = globalThis.indexedDB): Promise<boolean> {
  if (!idb) return false;
  const db = await openLegacy(idb, SESSION_DB_NAME);
  if (!db) return false;
  db.close();
  return true;
}

function all<T>(tx: IDBTransaction, store: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`Không đọc được kho ${store}.`));
  });
}

/** Browser-only, read-only migration export. Never creates or updates a store. */
export async function readIndexedDbSnapshot(
  idb: IDBFactory | undefined = globalThis.indexedDB,
  dbName = SESSION_DB_NAME,
): Promise<IndexedDbMigrationSnapshot> {
  if (!idb) throw new Error("Không truy cập được dữ liệu phiên cũ trên trình duyệt này.");
  const db = await openLegacy(idb, dbName);
  const empty = { sessions: [], assets: [], edits: [], folders: [] };
  if (!db) return empty;
  try {
    const available = stores.filter((store) => db.objectStoreNames.contains(store));
    if (!available.length) return empty;
    if (available.length !== stores.length) throw new Error("Thiếu kho dữ liệu phiên cũ; không thể di chuyển an toàn.");
    const tx = db.transaction(available, "readonly");
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Đọc dữ liệu phiên cũ bị gián đoạn."));
    });
    const [sessions, assets, edits, folders] = await Promise.all([
      all<SessionRecord>(tx, "sessions"), all<AssetRecord>(tx, "assets"), all<EditRecord>(tx, "edits"), all<FolderRecord>(tx, "folders"), done,
    ]);
    return { sessions, assets, edits, folders };
  } finally {
    db.close();
  }
}

function signature(snapshot: IndexedDbMigrationSnapshot): string {
  return JSON.stringify({ ...snapshot, assets: snapshot.assets.map(({ blob, ...asset }) => ({ ...asset, size: blob.size, type: blob.type })) });
}

/**
 * Retire only the verified source. A version-change transaction excludes legacy
 * writers while checking parity. Legacy app versions open version 1 explicitly.
 * Asset IDs refer to immutable originals in the legacy app.
 */
export async function deleteVerifiedLegacyDatabase(snapshot: IndexedDbMigrationSnapshot, onBlocked: () => void, idb = globalThis.indexedDB): Promise<void> {
  const expected = signature(snapshot);
  await new Promise<void>((resolve, reject) => {
    const request = idb.open(SESSION_DB_NAME, 2);
    let changed = false;
    request.onblocked = onBlocked;
    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction!;
      if (!db.objectStoreNames.length && !snapshot.assets.length && !snapshot.sessions.length && !snapshot.edits.length && !snapshot.folders.length) return;
      if (!stores.every((store) => db.objectStoreNames.contains(store))) {
        changed = true;
        tx.abort();
        return;
      }
      void Promise.all([all<SessionRecord>(tx, "sessions"), all<AssetRecord>(tx, "assets"), all<EditRecord>(tx, "edits"), all<FolderRecord>(tx, "folders")])
        .then(([sessions, assets, edits, folders]) => {
          if (signature({ sessions, assets, edits, folders }) !== expected) {
            changed = true;
            tx.abort();
            return;
          }
          for (const store of stores) db.deleteObjectStore(store);
        }).catch(() => { try { tx.abort(); } catch { /* Already aborted. */ } });
    };
    request.onsuccess = () => {
      const db = request.result;
      const hasStores = Boolean(db.objectStoreNames.length);
      db.close();
      if (hasStores) reject(new Error("Không thể khóa dữ liệu phiên cũ an toàn."));
      else resolve();
    };
    request.onerror = () => reject(changed
      ? new Error("Dữ liệu nguồn vừa thay đổi. Hãy đóng các tab cũ rồi kiểm tra lại.")
      : request.error ?? new Error("Không khóa được dữ liệu phiên cũ."));
  });
  return new Promise((resolve, reject) => {
    const request = idb.deleteDatabase(SESSION_DB_NAME);
    request.onblocked = onBlocked;
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Không xóa được dữ liệu phiên cũ sau khi xác minh."));
  });
}
