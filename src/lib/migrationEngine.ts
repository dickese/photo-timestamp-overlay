/**
 * IndexedDB (`photo-overlay-sessions`) -> SQLite + Drive migration engine (FEAT-005).
 *
 * Implements:
 * 1. `migrateSnapshotToSqliteAndDrive()` — imports session/folder/edit metadata
 *    preserving IDs, maps assets into SQLite (`asset_mappings` + `original_photos`
 *    for images), and uploads asset bytes via the injected `DriveAdapter`
 *    idempotently and resumable across restarts/partial failures.
 * 2. `verifyMigration()` — verifies record counts, FK integrity, metadata parity,
 *    orphan detection, and Drive readability. Never performs automatic cutover.
 */
import type { DatabaseSync } from "node:sqlite";
import type { IndexedDbMigrationSnapshot } from "./legacySessionSnapshot";
import type {
  MigrationRunSummary,
  MigrationVerifyIssue,
  MigrationVerifyResult,
  PersistenceErrorCode,
} from "../types/persistence";
import type { DriveAdapter } from "./driveAdapter";
import { isPersistenceError, toPersistenceError } from "./persistenceErrors";
import { PersistenceRepository } from "./persistenceRepository";
import { withTransaction } from "./sqliteDb";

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
 *   are inserted preserving source IDs. A retry never overwrites newer edits.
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
    const insertSession = db.prepare(`
      INSERT INTO sessions (
        id, name, kind, created_at, updated_at, image_count,
        settings_json, excel_info_json, excel_asset_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `);
    for (const s of snapshot.sessions) {
      const result = insertSession.run(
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
      summary.sessionsImported += Number(result.changes);
    }

    const insertFolder = db.prepare(`
      INSERT INTO folders (
        session_id, folder_number, label, address_lines_json, missing_address
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id, folder_number) DO NOTHING
    `);
    for (const f of snapshot.folders) {
      const result = insertFolder.run(
        f.sessionId,
        f.folderNumber,
        f.label,
        JSON.stringify(f.addressLines),
        f.missingAddress ? 1 : 0,
      );
      summary.foldersImported += Number(result.changes);
    }

    const insertEdit = db.prepare(`
      INSERT INTO edits (
        session_id, asset_id, item_order, folder_number, timestamp_value, address_lines_json
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, asset_id) DO NOTHING
    `);
    for (const e of snapshot.edits) {
      const result = insertEdit.run(
        e.sessionId,
        e.assetId,
        e.order,
        e.folderNumber,
        e.timestampValue,
        JSON.stringify(e.addressLines),
      );
      summary.editsImported += Number(result.changes);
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
        let driveFileId = mapRow.upload_state === "missing_remote" ? null : mapRow.drive_file_id;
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
  // Scope counts to this browser snapshot; other browsers may already use this SQLite DB.
  const sessionById = db.prepare("SELECT * FROM sessions WHERE id = ?");
  const folderById = db.prepare("SELECT * FROM folders WHERE session_id = ? AND folder_number = ?");
  const assetById = db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?");
  const photoById = db.prepare("SELECT * FROM original_photos WHERE id = ?");
  const editCount = db.prepare("SELECT COUNT(*) as c FROM edits WHERE session_id = ?");
  const folderCount = db.prepare("SELECT COUNT(*) as c FROM folders WHERE session_id = ?");
  const sourceSessionIds = new Set(snapshot.sessions.map(({ id }) => id));
  const sqliteSessions = snapshot.sessions.filter(({ id }) => sessionById.get(id)).length;
  const assetRows = snapshot.assets.map(({ assetId }) => assetById.get(assetId)).filter((row) => row !== undefined);
  const sqliteAssetMaps = assetRows.length;
  const sqlitePhotos = assetRows.filter(({ photo_id }) => typeof photo_id === "string" && photoById.get(photo_id)).length;
  const sqliteEdits = snapshot.sessions.reduce((count, { id }) => count + Number(editCount.get(id)?.c), 0);
  const sqliteFolders = snapshot.sessions.reduce((count, { id }) => count + Number(folderCount.get(id)?.c), 0);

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
    .all().filter((row) => sourceSessionIds.has(String(row.session_id)));
  for (const row of missingEditAssets) {
    issues.push({
      category: "orphan",
      id: String(row.asset_id),
      message: `Edit (session=${row.session_id}) tham chiếu asset chưa có mapping.`,
    });
  }

  // Check metadata integrity + Drive readability for every source asset.
  let metadataMismatches = 0;
  let checkedDriveFiles = 0;
  let readableDriveFiles = 0;

  function mismatch(id: string, message: string) {
    metadataMismatches++;
    issues.push({ category: "metadata", id, message });
  }

  const sourceAssets = new Map(snapshot.assets.map((asset) => [asset.assetId, asset.kind]));
  for (const session of snapshot.sessions) {
    const row = sessionById.get(session.id);
    if (!row || row.name !== session.name || row.kind !== session.kind || row.image_count !== session.imageCount ||
        row.created_at !== session.createdAt || row.updated_at !== session.updatedAt ||
        row.settings_json !== (session.settings ? JSON.stringify(session.settings) : null) ||
        row.excel_info_json !== (session.excelInfo ? JSON.stringify(session.excelInfo) : null) ||
        row.excel_asset_id !== (session.excelAssetId ?? null)) mismatch(session.id, "Metadata phiên không khớp dữ liệu nguồn.");
    if (session.excelAssetId && sourceAssets.get(session.excelAssetId) !== "excel") {
      issues.push({ category: "orphan", id: session.excelAssetId, message: "Phiên tham chiếu Excel không có trong nguồn." });
    }
  }
  for (const folder of snapshot.folders) {
    const row = folderById.get(folder.sessionId, folder.folderNumber);
    if (!row || row.label !== folder.label || row.missing_address !== Number(folder.missingAddress) ||
        row.address_lines_json !== JSON.stringify(folder.addressLines)) {
      mismatch(`${folder.sessionId}:${folder.folderNumber}`, "Metadata thư mục không khớp dữ liệu nguồn.");
    }
  }

  for (const asset of snapshot.assets) {
    const row = db
      .prepare(
        `SELECT asset_id, photo_id, drive_file_id, kind, file_name, mime_type,
                size_bytes, width, height, upload_state, correlation_key, created_at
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
          correlation_key: string;
          created_at: string;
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
      row.kind !== asset.kind || row.created_at !== asset.createdAt ||
      row.correlation_key !== migrationCorrelationKeyForAsset(asset.assetId)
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
    if (asset.kind === "image" && row.photo_id) {
      const photo = photoById.get(row.photo_id);
      if (!photo || photo.drive_file_id !== row.drive_file_id || photo.mime_type !== asset.mimeType ||
          photo.size_bytes !== asset.size || photo.width !== asset.width || photo.height !== asset.height || photo.upload_state !== "completed") {
        mismatch(asset.assetId, "Metadata ảnh gốc không khớp ánh xạ từ dữ liệu nguồn.");
      }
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
      if (isPersistenceError(error) && error.code === "remote_file_missing" &&
          row.correlation_key === migrationCorrelationKeyForAsset(asset.assetId)) {
        withTransaction(db, () => {
          db.prepare("UPDATE asset_mappings SET upload_state = 'missing_remote', last_error_code = ?, updated_at = ? WHERE asset_id = ?")
            .run(error.code, nowIso(), asset.assetId);
          if (row.photo_id) new PersistenceRepository(db).updateOriginalPhoto(row.photo_id, { uploadState: "missing_remote", lastErrorCode: error.code });
        });
      }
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
    if (sourceAssets.get(e.assetId) !== "image" || (e.folderNumber !== null && !folderById.get(e.sessionId, e.folderNumber))) {
      issues.push({ category: "orphan", id: e.assetId, message: "Edit tham chiếu ảnh hoặc thư mục không có trong nguồn." });
    }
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

  const ok = issues.length === 0;
  return {
    ok,
    counts,
    foreignKeyViolations: fkViolations.length,
    checkedDriveFiles,
    readableDriveFiles,
    orphanAssetMaps: issues.filter(({ category }) => category === "orphan").length,
    metadataMismatches,
    issues,
    cutoverReady: ok,
  };
}
