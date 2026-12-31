/**
 * IndexedDB repository for local-first editing sessions (FEAT-003).
 *
 * Single persistence boundary for the UI: components never issue ad-hoc
 * IndexedDB operations. Transactions are short (one store-set per call, no
 * decoding/rendering/UI waits while a transaction is open) and metadata
 * updates never touch the assets store.
 */
import type {
  AssetRecord,
  EditRecord,
  FolderRecord,
  SessionKind,
  SessionRecord,
} from "../types/session";

export const SESSION_DB_NAME = "photo-overlay-sessions";
export const SESSION_DB_VERSION = 1;

const STORE_SESSIONS = "sessions";
const STORE_ASSETS = "assets";
const STORE_EDITS = "edits";
const STORE_FOLDERS = "folders";

export type SessionStorageErrorKind = "quota" | "unavailable" | "storage";

export class SessionStorageError extends Error {
  readonly kind: SessionStorageErrorKind;

  constructor(kind: SessionStorageErrorKind, message: string, cause?: unknown) {
    super(message);
    this.name = "SessionStorageError";
    this.kind = kind;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

function toStorageError(error: unknown, context: string): SessionStorageError {
  if (error instanceof SessionStorageError) return error;
  const name =
    error instanceof DOMException
      ? error.name
      : (error as { name?: string } | null)?.name;
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return new SessionStorageError(
      "quota",
      `Hết dung lượng lưu trữ của trình duyệt khi ${context}. Hãy xóa bớt phiên cũ rồi thử lại.`,
      error,
    );
  }
  if (name === "SecurityError" || name === "InvalidStateError") {
    return new SessionStorageError(
      "unavailable",
      `Lưu trữ cục bộ không khả dụng khi ${context}. Ứng dụng vẫn dùng được trong phiên này nhưng sẽ không được lưu.`,
      error,
    );
  }
  return new SessionStorageError(
    "storage",
    `Không lưu được dữ liệu khi ${context}. Vui lòng thử lại.`,
    error,
  );
}

export function newSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new SessionStorageError(
        "unavailable",
        "Trình duyệt không hỗ trợ IndexedDB nên không lưu được phiên làm việc.",
      ),
    );
  }
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(SESSION_DB_NAME, SESSION_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        db.createObjectStore(STORE_ASSETS, { keyPath: "assetId" });
      }
      if (!db.objectStoreNames.contains(STORE_EDITS)) {
        const edits = db.createObjectStore(STORE_EDITS, {
          keyPath: ["sessionId", "assetId"],
        });
        edits.createIndex("sessionId", "sessionId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        const folders = db.createObjectStore(STORE_FOLDERS, {
          keyPath: ["sessionId", "folderNumber"],
        });
        folders.createIndex("sessionId", "sessionId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(toStorageError(request.error, "mở cơ sở dữ liệu cục bộ"));
  });
  // Do not cache a rejected open forever (e.g. transient unavailability).
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function runRead<T>(
  stores: string[],
  context: string,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  try {
    const db = await openDb();
    const tx = db.transaction(stores, "readonly");
    const result = await work(tx);
    await transactionDone(tx);
    return result;
  } catch (error) {
    throw toStorageError(error, context);
  }
}

async function runWrite<T>(
  stores: string[],
  context: string,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  try {
    const db = await openDb();
    const tx = db.transaction(stores, "readwrite");
    const done = transactionDone(tx);
    const result = await work(tx);
    await done;
    return result;
  } catch (error) {
    throw toStorageError(error, context);
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

export interface CreateSessionInput {
  kind: SessionKind;
  name: string;
  settings?: Record<string, unknown> | null;
  excelInfo?: Record<string, unknown> | null;
  excelAssetId?: string | null;
}

export async function createSession(input: CreateSessionInput): Promise<SessionRecord> {
  const ts = nowIso();
  const record: SessionRecord = {
    id: newSessionId(),
    name: input.name,
    kind: input.kind,
    createdAt: ts,
    updatedAt: ts,
    imageCount: 0,
    settings: input.settings ?? null,
    excelInfo: input.excelInfo ?? null,
    excelAssetId: input.excelAssetId ?? null,
  };
  await runWrite([STORE_SESSIONS], "tạo phiên", async (tx) => {
    await requestToPromise(tx.objectStore(STORE_SESSIONS).put(record));
  });
  return record;
}

export async function getSession(sessionId: string): Promise<SessionRecord | undefined> {
  return runRead([STORE_SESSIONS], "đọc phiên", async (tx) =>
    requestToPromise(tx.objectStore(STORE_SESSIONS).get(sessionId)),
  );
}

/** Lists session summaries only; never reads the assets store. */
export async function listSessions(): Promise<SessionRecord[]> {
  const records = await runRead([STORE_SESSIONS], "liệt kê phiên", async (tx) =>
    requestToPromise(tx.objectStore(STORE_SESSIONS).getAll()),
  );
  return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface SessionPatch {
  name?: string;
  imageCount?: number;
  settings?: Record<string, unknown> | null;
  excelInfo?: Record<string, unknown> | null;
  excelAssetId?: string | null;
}

export async function updateSession(
  sessionId: string,
  patch: SessionPatch,
): Promise<SessionRecord | undefined> {
  return runWrite([STORE_SESSIONS], "cập nhật phiên", async (tx) => {
    const store = tx.objectStore(STORE_SESSIONS);
    const existing = await requestToPromise(store.get(sessionId));
    if (!existing) return undefined;
    const updated: SessionRecord = {
      ...existing,
      ...patch,
      updatedAt: nowIso(),
    };
    await requestToPromise(store.put(updated));
    return updated;
  });
}

export async function saveAsset(asset: AssetRecord): Promise<void> {
  await runWrite([STORE_ASSETS], "lưu ảnh gốc", async (tx) => {
    await requestToPromise(tx.objectStore(STORE_ASSETS).put(asset));
  });
}

export async function getAsset(assetId: string): Promise<AssetRecord | undefined> {
  return runRead([STORE_ASSETS], "đọc ảnh gốc", async (tx) =>
    requestToPromise(tx.objectStore(STORE_ASSETS).get(assetId)),
  );
}

/** Metadata-only write: touches edits (+ session updatedAt), never assets. */
export async function upsertEdit(edit: EditRecord): Promise<void> {
  await runWrite([STORE_EDITS, STORE_SESSIONS], "lưu metadata ảnh", async (tx) => {
    await requestToPromise(tx.objectStore(STORE_EDITS).put(edit));
    const sessions = tx.objectStore(STORE_SESSIONS);
    const session = await requestToPromise(sessions.get(edit.sessionId));
    if (session) {
      await requestToPromise(sessions.put({ ...session, updatedAt: nowIso() }));
    }
  });
}

export async function deleteEdit(sessionId: string, assetId: string): Promise<void> {
  await runWrite([STORE_EDITS], "xóa metadata ảnh", async (tx) => {
    await requestToPromise(
      tx.objectStore(STORE_EDITS).delete([sessionId, assetId]),
    );
  });
}

export async function listEdits(sessionId: string): Promise<EditRecord[]> {
  const edits = await runRead([STORE_EDITS], "đọc metadata ảnh", async (tx) =>
    requestToPromise(
      tx.objectStore(STORE_EDITS).index("sessionId").getAll(sessionId),
    ),
  );
  return edits.sort((a, b) => a.order - b.order);
}

export async function upsertFolder(folder: FolderRecord): Promise<void> {
  await runWrite([STORE_FOLDERS], "lưu folder batch", async (tx) => {
    await requestToPromise(tx.objectStore(STORE_FOLDERS).put(folder));
  });
}

export async function listFolders(sessionId: string): Promise<FolderRecord[]> {
  const folders = await runRead([STORE_FOLDERS], "đọc folder batch", async (tx) =>
    requestToPromise(
      tx.objectStore(STORE_FOLDERS).index("sessionId").getAll(sessionId),
    ),
  );
  return folders.sort((a, b) => a.folderNumber - b.folderNumber);
}

/**
 * Deletes a session, its edits/folders, then any assets (images and the
 * saved Excel file) that no remaining record references.
 */
export async function deleteSession(sessionId: string): Promise<void> {
  const orphanCandidates = await runWrite(
    [STORE_SESSIONS, STORE_EDITS, STORE_FOLDERS],
    "xóa phiên",
    async (tx) => {
      const sessions = tx.objectStore(STORE_SESSIONS);
      const editsStore = tx.objectStore(STORE_EDITS);
      const session = await requestToPromise(sessions.get(sessionId));
      const edits = await requestToPromise(
        editsStore.index("sessionId").getAll(sessionId),
      );
      for (const edit of edits) {
        await requestToPromise(
          editsStore.delete([edit.sessionId, edit.assetId]),
        );
      }
      const folders = await requestToPromise(
        tx.objectStore(STORE_FOLDERS).index("sessionId").getAll(sessionId),
      );
      for (const folder of folders) {
        await requestToPromise(
          tx
            .objectStore(STORE_FOLDERS)
            .delete([folder.sessionId, folder.folderNumber]),
        );
      }
      await requestToPromise(sessions.delete(sessionId));
      const candidates = edits.map((edit) => edit.assetId);
      if (session?.excelAssetId) candidates.push(session.excelAssetId);
      return candidates;
    },
  );
  if (orphanCandidates.length === 0) return;

  await runWrite(
    [STORE_EDITS, STORE_SESSIONS, STORE_ASSETS],
    "dọn asset của phiên đã xóa",
    async (tx) => {
      const referenced = new Set<string>();
      const remainingEdits = await requestToPromise(
        tx.objectStore(STORE_EDITS).getAll(),
      );
      for (const edit of remainingEdits) referenced.add(edit.assetId);
      const remainingSessions = await requestToPromise(
        tx.objectStore(STORE_SESSIONS).getAll(),
      );
      for (const session of remainingSessions) {
        if (session.excelAssetId) referenced.add(session.excelAssetId);
      }
      const assets = tx.objectStore(STORE_ASSETS);
      for (const assetId of new Set(orphanCandidates)) {
        if (!referenced.has(assetId)) {
          await requestToPromise(assets.delete(assetId));
        }
      }
    },
  );
}
