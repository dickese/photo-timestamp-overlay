/**
 * IndexedDB (`photo-overlay-sessions`) -> SQLite + Drive migration engine (FEAT-005).
 *
 * Implements:
 * 1. `readIndexedDbSnapshot()` — read-only export matching FEAT-003 store names/shapes
 *    (`sessions`, `assets`, `edits`, `folders`). Never modifies or deletes IndexedDB.
 * 2. `migrateSnapshotToSqliteAndDrive()` — imports session/folder/edit metadata
 *    preserving IDs, maps assets into SQLite (`asset_mappings` + `original_photos`
 *    for images), and uploads asset bytes via the injected `DriveAdapter`
 *    idempotently and resumable across restarts/partial failures.
 * 3. `verifyMigration()` — verifies record counts, FK integrity, metadata parity,
 *    orphan detection, and Drive readability. Never performs automatic cutover.
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  AssetRecord,
  EditRecord,
  FolderRecord,
  SessionRecord,
} from "../types/session";
import type {
  MigrationRunSummary,
  MigrationVerifyIssue,
  MigrationVerifyResult,
  PersistenceErrorCode,
} from "../types/persistence";
import type { DriveAdapter } from "./driveAdapter";
import { isPersistenceError, toPersistenceError } from "./persistenceErrors";
import { PersistenceRepository } from "./persistenceRepository";
import {
  SESSION_DB_NAME,
  SESSION_DB_VERSION,
} from "./sessionRepository";
import { withTransaction } from "./sqliteDb";

const STORE_SESSIONS = "sessions";
const STORE_ASSETS = "assets";
const STORE_EDITS = "edits";
const STORE_FOLDERS = "folders";

export interface IndexedDbMigrationSnapshot {
  sessions: SessionRecord[];
  assets: AssetRecord[];
  edits: EditRecord[];
  folders: FolderRecord[];
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Reads all four stores from the existing IndexedDB `photo-overlay-sessions`
 * database in read-only mode. Safe to call repeatedly before cutover.
 */
export async function readIndexedDbSnapshot(
  idb: IDBFactory | undefined = globalThis.indexedDB,
  dbName = SESSION_DB_NAME,
  dbVersion = SESSION_DB_VERSION,
): Promise<IndexedDbMigrationSnapshot> {
  if (!idb) {
    throw toPersistenceError(
      new Error("IndexedDB is unavailable"),
      "config_error",
      "mở IndexedDB nguồn để migrate",
    );
  }

  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(dbName, dbVersion);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Cannot open IndexedDB"));
  });

  try {
    const storeNames = [
      STORE_SESSIONS,
      STORE_ASSETS,
      STORE_EDITS,
      STORE_FOLDERS,
    ].filter((name) => db.objectStoreNames.contains(name));

    if (storeNames.length === 0) {
      return { sessions: [], assets: [], edits: [], folders: [] };
    }

    const tx = db.transaction(storeNames, "readonly");
    const done = transactionDone(tx);

    const sessions = db.objectStoreNames.contains(STORE_SESSIONS)
      ? await requestToPromise<SessionRecord[]>(
          tx.objectStore(STORE_SESSIONS).getAll(),
        )
      : [];
    const assets = db.objectStoreNames.contains(STORE_ASSETS)
      ? await requestToPromise<AssetRecord[]>(
          tx.objectStore(STORE_ASSETS).getAll(),
        )
      : [];
    const edits = db.objectStoreNames.contains(STORE_EDITS)
      ? await requestToPromise<EditRecord[]>(tx.objectStore(STORE_EDITS).getAll())
      : [];
    const folders = db.objectStoreNames.contains(STORE_FOLDERS)
      ? await requestToPromise<FolderRecord[]>(
          tx.objectStore(STORE_FOLDERS).getAll(),
        )
      : [];

    await done;
    return { sessions, assets, edits, folders };
  } finally {
    db.close();
  }
}

export function migrationCorrelationKeyForAsset(assetId: string): string {
  return `idb-asset:${assetId}`;
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Idempotent, resumable migration from a snapshot into SQLite + Drive.
 *
 * - Metadata (`sessions`, `folders`, `edits`, `asset_mappings`, `original_photos`)
 *   are upserted preserving source IDs.
 * - Asset Blobs are never written to SQLite; bytes go solely to `drive`.
 * - If uploading asset N fails, assets 1..N-1 remain `completed` and asset N is
 *   marked `failed` with its error code/message so the next run resumes cleanly
 *   without duplicating already uploaded Drive files.
 */
export async function migrateSnapshotToSqliteAndDrive(
  snapshot: IndexedDbMigrationSnapshot,
  db: DatabaseSync,
  drive: DriveAdapter,
): Promise<MigrationRunSummary> {
  const repo = new PersistenceRepository(db);
  const summary: MigrationRunSummary = {
    sessionsImported: 0,
    foldersImported: 0,
    editsImported: 0,
    assetsImported: 0,
    assetsUploaded: 0,
    assetsSkippedAlreadyUploaded: 0,
    assetsFailed: [],
  };

  // Phase 1: import metadata inside one transaction (never reads/writes Blobs).
  withTransaction(db, () => {
    const upsertSession = db.prepare(`
      INSERT INTO sessions (
        id, name, kind, created_at, updated_at, image_count,
        settings_json, excel_info_json, excel_asset_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        kind = excluded.kind,
        updated_at = excluded.updated_at,
        image_count = excluded.image_count,
        settings_json = excluded.settings_json,
        excel_info_json = excluded.excel_info_json,
        excel_asset_id = excluded.excel_asset_id
    `);
    for (const s of snapshot.sessions) {
      upsertSession.run(
        s.id,
        s.name,
        s.kind,
        s.createdAt,
        s.updatedAt,
        s.imageCount,
        s.settings ? JSON.stringify(s.settings) : null,
        s.excelInfo ? JSON.stringify(s.excelInfo) : null,
        s.excelAssetId ?? null,
      );
      summary.sessionsImported++;
    }

    const upsertFolder = db.prepare(`
      INSERT INTO folders (
        session_id, folder_number, label, address_lines_json, missing_address
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id, folder_number) DO UPDATE SET
        label = excluded.label,
        address_lines_json = excluded.address_lines_json,
        missing_address = excluded.missing_address
    `);
    for (const f of snapshot.folders) {
      upsertFolder.run(
        f.sessionId,
        f.folderNumber,
        f.label,
        JSON.stringify(f.addressLines),
        f.missingAddress ? 1 : 0,
      );
      summary.foldersImported++;
    }

    const upsertEdit = db.prepare(`
      INSERT INTO edits (
        session_id, asset_id, item_order, folder_number, timestamp_value, address_lines_json
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, asset_id) DO UPDATE SET
        item_order = excluded.item_order,
        folder_number = excluded.folder_number,
        timestamp_value = excluded.timestamp_value,
        address_lines_json = excluded.address_lines_json
    `);
    for (const e of snapshot.edits) {
      upsertEdit.run(
        e.sessionId,
        e.assetId,
        e.order,
        e.folderNumber,
        e.timestampValue,
        JSON.stringify(e.addressLines),
      );
      summary.editsImported++;
    }

    const upsertAssetMap = db.prepare(`
      INSERT INTO asset_mappings (
        asset_id, photo_id, drive_file_id, kind, file_name, mime_type,
        size_bytes, width, height, upload_state, correlation_key,
        last_error_code, last_error_message, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(asset_id) DO NOTHING
    `);

    for (const asset of snapshot.assets) {
      const correlationKey = migrationCorrelationKeyForAsset(asset.assetId);
      let photoId: string | null = null;
      if (asset.kind === "image") {
        const { photo } = repo.getOrCreateOriginalPhoto({
          id: asset.assetId,
          mimeType: asset.mimeType,
          sizeBytes: asset.size,
          width: asset.width,
          height: asset.height,
          correlationKey,
          uploadState: "pending",
        });
        photoId = photo.id;
      }

      const result = upsertAssetMap.run(
        asset.assetId,
        photoId,
        null,
        asset.kind,
        asset.fileName,
        asset.mimeType,
        asset.size,
        asset.width,
        asset.height,
        "pending",
        correlationKey,
        null,
        null,
        asset.createdAt,
        nowIso(),
      );
      if (Number(result.changes) > 0) {
        summary.assetsImported++;
      }
    }
  });

  // Phase 2: upload original asset bytes to Drive (resumable, idempotent per asset).
  for (const asset of snapshot.assets) {
    const mapRow = db
      .prepare(
        "SELECT asset_id, photo_id, drive_file_id, upload_state, correlation_key FROM asset_mappings WHERE asset_id = ?",
      )
      .get(asset.assetId) as
      | {
          asset_id: string;
          photo_id: string | null;
          drive_file_id: string | null;
          upload_state: string;
          correlation_key: string;
        }
      | undefined;

    if (!mapRow) continue;

    if (mapRow.upload_state === "completed" && mapRow.drive_file_id) {
      summary.assetsSkippedAlreadyUploaded++;
      continue;
    }

    const bytes = await blobToUint8Array(asset.blob);

    try {
      if (asset.kind === "image") {
        const { photo, uploaded } = await repo.uploadOriginalPhotoIdempotent(
          {
            id: mapRow.photo_id ?? asset.assetId,
            bytes,
            mimeType: asset.mimeType,
            fileName: asset.fileName,
            width: asset.width,
            height: asset.height,
            correlationKey: mapRow.correlation_key,
          },
          drive,
        );

        db.prepare(
          `UPDATE asset_mappings
           SET photo_id = ?, drive_file_id = ?, upload_state = ?,
               last_error_code = NULL, last_error_message = NULL, updated_at = ?
           WHERE asset_id = ?`,
        ).run(photo.id, photo.driveFileId, "completed", nowIso(), asset.assetId);

        if (uploaded) summary.assetsUploaded++;
        else summary.assetsSkippedAlreadyUploaded++;
      } else {
        // Non-image (e.g. saved Excel workbook): upload directly via correlationKey.
        let driveFileId = mapRow.drive_file_id;
        let uploaded = false;
        if (!driveFileId && drive.findByCorrelationKey) {
          const existing = await drive.findByCorrelationKey(mapRow.correlation_key);
          if (existing) driveFileId = existing.driveFileId;
        }
        if (!driveFileId) {
          const res = await drive.uploadOriginal({
            bytes,
            mimeType: asset.mimeType,
            fileName: asset.fileName,
            correlationKey: mapRow.correlation_key,
          });
          driveFileId = res.driveFileId;
          uploaded = true;
        }

        db.prepare(
          `UPDATE asset_mappings
           SET drive_file_id = ?, upload_state = 'completed',
               last_error_code = NULL, last_error_message = NULL, updated_at = ?
           WHERE asset_id = ?`,
        ).run(driveFileId, nowIso(), asset.assetId);

        if (uploaded) summary.assetsUploaded++;
        else summary.assetsSkippedAlreadyUploaded++;
      }
    } catch (error) {
      const typed = isPersistenceError(error)
        ? error
        : toPersistenceError(
            error,
            "transient_network",
            `migrate asset ${asset.assetId}`,
          );
      const code: PersistenceErrorCode = typed.code;
      db.prepare(
        `UPDATE asset_mappings
         SET upload_state = ?, last_error_code = ?, last_error_message = ?, updated_at = ?
         WHERE asset_id = ?`,
      ).run(
        code === "remote_file_missing" ? "missing_remote" : "failed",
        code,
        typed.message,
        nowIso(),
        asset.assetId,
      );
      summary.assetsFailed.push({
        assetId: asset.assetId,
        code,
        message: typed.message,
      });
    }
  }

  return summary;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Verifies migrated SQLite state + Drive readability against the IndexedDB source snapshot.
 * Does NOT cut over or mutate/delete the IndexedDB source.
 */
export async function verifyMigration(
  snapshot: IndexedDbMigrationSnapshot,
  db: DatabaseSync,
  drive: DriveAdapter,
): Promise<MigrationVerifyResult> {
  const issues: MigrationVerifyIssue[] = [];

  const sqliteSessions = Number(
    (db.prepare("SELECT COUNT(*) as c FROM sessions").get() as { c: number }).c,
  );
  const sqliteAssetMaps = Number(
    (db.prepare("SELECT COUNT(*) as c FROM asset_mappings").get() as { c: number }).c,
  );
  const sqliteEdits = Number(
    (db.prepare("SELECT COUNT(*) as c FROM edits").get() as { c: number }).c,
  );
  const sqliteFolders = Number(
    (db.prepare("SELECT COUNT(*) as c FROM folders").get() as { c: number }).c,
  );
  const sqlitePhotos = Number(
    (db.prepare("SELECT COUNT(*) as c FROM original_photos").get() as { c: number }).c,
  );

  const counts = {
    source: {
      sessions: snapshot.sessions.length,
      assets: snapshot.assets.length,
      edits: snapshot.edits.length,
      folders: snapshot.folders.length,
    },
    sqlite: {
      sessions: sqliteSessions,
      assetMaps: sqliteAssetMaps,
      edits: sqliteEdits,
      folders: sqliteFolders,
      photos: sqlitePhotos,
    },
  };

  if (sqliteSessions !== snapshot.sessions.length) {
    issues.push({
      category: "count",
      message: `Số lượng sessions lệch: nguồn=${snapshot.sessions.length}, SQLite=${sqliteSessions}.`,
    });
  }
  if (sqliteAssetMaps !== snapshot.assets.length) {
    issues.push({
      category: "count",
      message: `Số lượng asset_mappings lệch: nguồn=${snapshot.assets.length}, SQLite=${sqliteAssetMaps}.`,
    });
  }
  if (sqliteEdits !== snapshot.edits.length) {
    issues.push({
      category: "count",
      message: `Số lượng edits lệch: nguồn=${snapshot.edits.length}, SQLite=${sqliteEdits}.`,
    });
  }
  if (sqliteFolders !== snapshot.folders.length) {
    issues.push({
      category: "count",
      message: `Số lượng folders lệch: nguồn=${snapshot.folders.length}, SQLite=${sqliteFolders}.`,
    });
  }

  // Foreign key check via SQLite built-in integrity pragma.
  const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
  if (fkViolations.length > 0) {
    issues.push({
      category: "foreign_key",
      message: `Phát hiện ${fkViolations.length} vi phạm khóa ngoại trong SQLite.`,
    });
  }

  // Check edits reference existing asset_mappings (logical orphan check).
  const missingEditAssets = db
    .prepare(
      `SELECT e.session_id, e.asset_id FROM edits e
       LEFT JOIN asset_mappings m ON m.asset_id = e.asset_id
       WHERE m.asset_id IS NULL`,
    )
    .all() as Array<{ session_id: string; asset_id: string }>;
  for (const row of missingEditAssets) {
    issues.push({
      category: "orphan",
      id: row.asset_id,
      message: `Edit (session=${row.session_id}) tham chiếu asset chưa có mapping.`,
    });
  }

  // Check metadata integrity + Drive readability for every source asset.
  let metadataMismatches = 0;
  let checkedDriveFiles = 0;
  let readableDriveFiles = 0;

  for (const asset of snapshot.assets) {
    const row = db
      .prepare(
        `SELECT asset_id, photo_id, drive_file_id, kind, file_name, mime_type,
                size_bytes, width, height, upload_state
         FROM asset_mappings WHERE asset_id = ?`,
      )
      .get(asset.assetId) as
      | {
          asset_id: string;
          photo_id: string | null;
          drive_file_id: string | null;
          kind: string;
          file_name: string;
          mime_type: string;
          size_bytes: number;
          width: number;
          height: number;
          upload_state: string;
        }
      | undefined;

    if (!row) {
      metadataMismatches++;
      issues.push({
        category: "metadata",
        id: asset.assetId,
        message: `Thiếu asset_mappings cho asset '${asset.assetId}'.`,
      });
      continue;
    }

    if (
      row.file_name !== asset.fileName ||
      row.mime_type !== asset.mimeType ||
      Number(row.size_bytes) !== asset.size ||
      Number(row.width) !== asset.width ||
      Number(row.height) !== asset.height ||
      row.kind !== asset.kind
    ) {
      metadataMismatches++;
      issues.push({
        category: "metadata",
        id: asset.assetId,
        message: `Metadata asset '${asset.assetId}' không khớp giữa nguồn và SQLite.`,
      });
    }

    if (asset.kind === "image" && !row.photo_id) {
      metadataMismatches++;
      issues.push({
        category: "metadata",
        id: asset.assetId,
        message: `Asset ảnh '${asset.assetId}' thiếu ánh xạ photo_id trong original_photos.`,
      });
    }

    if (row.upload_state !== "completed" || !row.drive_file_id) {
      issues.push({
        category: "drive_readability",
        id: asset.assetId,
        message: `Asset '${asset.assetId}' chưa hoàn tất upload Drive (state=${row.upload_state}).`,
      });
      continue;
    }

    checkedDriveFiles++;
    try {
      const downloaded = await drive.downloadOriginal(row.drive_file_id);
      const expected = await blobToUint8Array(asset.blob);
      if (!bytesEqual(downloaded.bytes, expected)) {
        issues.push({
          category: "drive_readability",
          id: asset.assetId,
          message: `Bytes tải lại từ Drive cho asset '${asset.assetId}' không khớp nguồn.`,
        });
      } else {
        readableDriveFiles++;
      }
    } catch (error) {
      issues.push({
        category: "drive_readability",
        id: asset.assetId,
        message: `Không đọc lại được asset '${asset.assetId}' từ Drive: ${
          isPersistenceError(error) ? error.code : "unknown"
        }.`,
      });
    }
  }

  // Verify edit metadata parity (timestamp + addressLines).
  for (const e of snapshot.edits) {
    const row = db
      .prepare(
        `SELECT timestamp_value, address_lines_json, item_order, folder_number
         FROM edits WHERE session_id = ? AND asset_id = ?`,
      )
      .get(e.sessionId, e.assetId) as
      | {
          timestamp_value: string;
          address_lines_json: string;
          item_order: number;
          folder_number: number | null;
        }
      | undefined;

    if (
      !row ||
      row.timestamp_value !== e.timestampValue ||
      row.address_lines_json !== JSON.stringify(e.addressLines) ||
      Number(row.item_order) !== e.order ||
      row.folder_number !== e.folderNumber
    ) {
      metadataMismatches++;
      issues.push({
        category: "metadata",
        id: `${e.sessionId}:${e.assetId}`,
        message: `Edit '${e.sessionId}:${e.assetId}' lệch metadata giữa nguồn và SQLite.`,
      });
    }
  }

  // Orphan asset_mappings whose assetId does not appear in source snapshot.
  const sourceAssetIds = new Set(snapshot.assets.map((a) => a.assetId));
  const allMappedIds = db
    .prepare("SELECT asset_id FROM asset_mappings")
    .all() as Array<{ asset_id: string }>;
  const orphanMaps = allMappedIds.filter(
    (r) => !sourceAssetIds.has(r.asset_id),
  );
  for (const o of orphanMaps) {
    issues.push({
      category: "orphan",
      id: o.asset_id,
      message: `asset_mappings chứa bản ghi thừa '${o.asset_id}' không có ở nguồn.`,
    });
  }

  const ok = issues.length === 0;
  return {
    ok,
    counts,
    foreignKeyViolations: fkViolations.length,
    checkedDriveFiles,
    readableDriveFiles,
    orphanAssetMaps: orphanMaps.length + missingEditAssets.length,
    metadataMismatches,
    issues,
    cutoverReady: ok,
  };
}
