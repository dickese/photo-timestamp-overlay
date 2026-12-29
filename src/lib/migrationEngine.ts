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
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { IndexedDbMigrationSnapshot } from "./legacySessionSnapshot";
import type {
  MigrationRunSummary,
  MigrationVerifyIssue,
  MigrationVerifyResult,
  PersistenceErrorCode,
} from "../types/persistence";
import type { DriveAdapter } from "./driveAdapter";
import { isPersistenceError, PersistenceError, toPersistenceError } from "./persistenceErrors";
import { PersistenceRepository } from "./persistenceRepository";
import { assertNoPendingDriveCleanup, withTransaction } from "./sqliteDb";

export function migrationCorrelationKeyForAsset(assetId: string): string {
  return `idb-asset:${assetId}`;
}

export const LEGACY_MIGRATION_STATE_KEY = "legacy_idb_migration_state";

/**
 * Durable migration ownership/state marker stored in `app_settings`.
 *
 * - `status: "in_progress"` means the legacy IndexedDB snapshot is still
 *   authoritative (verification has not passed yet), so retries may synchronise
 *   rows that this migration itself created/owns.
 * - `status: "verified"` means verification passed for `verifiedSnapshotHash`
 *   and the browser is allowed to attempt cutover. The legacy snapshot is still
 *   authoritative (the browser may still fail its locked read-side recheck and
 *   keep IndexedDB), so a retry with changed data may still synchronise owned
 *   rows.
 * - `status: "finalized"` is the irreversible cutover acknowledgement written
 *   only after the browser's locked read-side recheck succeeds and immediately
 *   before destructive local deletion. Migration-owned rows are now active
 *   backend data and must never be overwritten by stale or differing retries.
 */
export interface LegacyMigrationState {
  version: 1;
  status: "in_progress" | "verified" | "finalized";
  verifiedSnapshotHash: string | null;
  verifiedTarget?: { hash: string; sessionIds: string[]; assetIds: string[] };
  owned: {
    sessions: string[];
    folders: string[];
    edits: string[];
    assets: string[];
  };
}

interface MigrationOwnership {
  sessions: Set<string>;
  folders: Set<string>;
  edits: Set<string>;
  assets: Set<string>;
}

function pairKey(first: string, second: string | number): string {
  return JSON.stringify([first, second]);
}

function backendChildLookup(db: DatabaseSync) {
  const marked = db.prepare("SELECT 1 FROM session_backend_children WHERE session_id = ? AND kind = ? AND child_id = ?");
  return (sessionId: string, kind: "folder" | "edit", id: string | number) => Boolean(marked.get(sessionId, kind, String(id)));
}

function backendFolderDependency(db: DatabaseSync) {
  return db.prepare(`SELECT 1 FROM edits e JOIN session_backend_children b
    ON b.session_id = e.session_id AND b.kind = 'edit' AND b.child_id = e.asset_id
    WHERE e.session_id = ? AND e.folder_number = ? LIMIT 1`);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function emptyMigrationState(): LegacyMigrationState {
  return {
    version: 1,
    status: "in_progress",
    verifiedSnapshotHash: null,
    owned: { sessions: [], folders: [], edits: [], assets: [] },
  };
}

function readMigrationState(db: DatabaseSync): LegacyMigrationState {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(LEGACY_MIGRATION_STATE_KEY);
  if (!row) return emptyMigrationState();
  try {
    const parsed = JSON.parse(String(row.value)) as Partial<LegacyMigrationState> | null;
    if (parsed?.version !== 1 || (parsed.status !== "in_progress" && parsed.status !== "verified" && parsed.status !== "finalized")) {
      throw new Error("Invalid migration state");
    }
    const owned = (parsed.owned ?? {}) as Partial<LegacyMigrationState["owned"]>;
    const verifiedSnapshotHash =
      typeof parsed.verifiedSnapshotHash === "string" && parsed.verifiedSnapshotHash.length > 0
        ? parsed.verifiedSnapshotHash
        : null;
    if (parsed.status !== "in_progress" && !verifiedSnapshotHash) throw new Error("Missing verified snapshot hash");
    return {
      version: 1,
      status: parsed.status,
      verifiedSnapshotHash,
      verifiedTarget: parsed.verifiedTarget && typeof parsed.verifiedTarget.hash === "string" ? {
        hash: parsed.verifiedTarget.hash,
        sessionIds: stringArray(parsed.verifiedTarget.sessionIds),
        assetIds: stringArray(parsed.verifiedTarget.assetIds),
      } : undefined,
      owned: {
        sessions: stringArray(owned.sessions),
        folders: stringArray(owned.folders),
        edits: stringArray(owned.edits),
        assets: stringArray(owned.assets),
      },
    };
  } catch {
    // A corrupt marker is not an old, unmarked import: cutover could already
    // have happened, so fail closed instead of assuming legacy ownership.
    throw new PersistenceError("conflict", "Không đọc được trạng thái di chuyển. Không thay đổi dữ liệu hiện có.");
  }
}

function saveMigrationState(db: DatabaseSync, state: LegacyMigrationState): void {
  const normalized: LegacyMigrationState = {
    version: 1,
    status:
      (state.status === "verified" || state.status === "finalized") && state.verifiedSnapshotHash
        ? state.status
        : "in_progress",
    verifiedSnapshotHash: state.verifiedSnapshotHash,
    verifiedTarget: state.verifiedTarget,
    owned: {
      sessions: [...new Set(state.owned.sessions)].sort(),
      folders: [...new Set(state.owned.folders)].sort(),
      edits: [...new Set(state.owned.edits)].sort(),
      assets: [...new Set(state.owned.assets)].sort(),
    },
  };
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(LEGACY_MIGRATION_STATE_KEY, JSON.stringify(normalized), nowIso());
}

/**
 * Deterministic metadata fingerprint of a legacy snapshot (Blob content is
 * represented by the immutable metadata fields validated at import time).
 */
export function migrationSnapshotHash(snapshot: IndexedDbMigrationSnapshot): string {
  const canonical = {
    sessions: [...snapshot.sessions]
      .map((session) => ({
        id: session.id,
        name: session.name,
        kind: session.kind,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        imageCount: session.imageCount,
        settings: session.settings ?? null,
        excelInfo: session.excelInfo ?? null,
        excelAssetId: session.excelAssetId ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    assets: [...snapshot.assets]
      .map((asset) => ({
        assetId: asset.assetId,
        kind: asset.kind,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
        size: asset.size,
        width: asset.width,
        height: asset.height,
        createdAt: asset.createdAt,
      }))
      .sort((a, b) => a.assetId.localeCompare(b.assetId)),
    edits: [...snapshot.edits]
      .map((edit) => ({
        sessionId: edit.sessionId,
        assetId: edit.assetId,
        order: edit.order,
        folderNumber: edit.folderNumber,
        timestampValue: edit.timestampValue,
        addressLines: edit.addressLines,
      }))
      .sort((a, b) => pairKey(a.sessionId, a.assetId).localeCompare(pairKey(b.sessionId, b.assetId))),
    folders: [...snapshot.folders]
      .map((folder) => ({
        sessionId: folder.sessionId,
        folderNumber: folder.folderNumber,
        label: folder.label,
        addressLines: folder.addressLines,
        missingAddress: folder.missingAddress,
      }))
      .sort((a, b) => pairKey(a.sessionId, a.folderNumber).localeCompare(pairKey(b.sessionId, b.folderNumber))),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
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
 *   preserves source IDs. Before final cutover the legacy IndexedDB snapshot remains
 *   authoritative, so a retry with a changed snapshot synchronises only rows
 *   durably owned by this migration (tracked in `app_settings`). Pre-existing or
 *   active backend rows are never overwritten. Server verification success alone
 *   (`status: "verified"`) does NOT lock rows: the browser may still fail its
 *   read-side recheck and keep IndexedDB, so a changed re-submit must be allowed.
 * - Only after the browser explicitly finalizes/acknowledges cutover
 *   (`status: "finalized"`) are migrated rows active backend data: a retry with a
 *   different snapshot is rejected with `conflict`, while an identical retry
 *   stays read-only idempotent.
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

  const snapshotHash = migrationSnapshotHash(snapshot);
  const storedState = readMigrationState(db);
  const finalizedHash = storedState.status === "finalized" ? storedState.verifiedSnapshotHash : null;
  const locked = finalizedHash !== null;
  if (locked && finalizedHash !== snapshotHash) {
    throw new PersistenceError(
      "conflict",
      "Chuyển đổi đã hoàn tất cho bản dữ liệu cũ khác. Dữ liệu hiện tại được giữ nguyên.",
    );
  }

  const owned: MigrationOwnership = {
    sessions: new Set(storedState.owned.sessions),
    folders: new Set(storedState.owned.folders),
    edits: new Set(storedState.owned.edits),
    assets: new Set(storedState.owned.assets),
  };

  // Phase 1: import/synchronise metadata inside one transaction (never reads/writes Blobs).
  // Only after explicit finalization (`locked`) metadata is frozen so active backend data
  // cannot be overwritten or resurrected by a stale retry of the finalized snapshot.
  if (!locked) {
    withTransaction(db, () => {
      const snapshotSessionIds = new Set<string>();
      const sessionRow = db.prepare("SELECT *, COALESCE(pre_edit_updated_at, updated_at) AS metadata_updated_at FROM sessions WHERE id = ?");
      const backendChild = backendChildLookup(db);
      const insertSession = db.prepare(`
        INSERT INTO sessions (
          id, name, kind, created_at, updated_at, image_count,
          settings_json, excel_info_json, excel_asset_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `);
      const updateSession = db.prepare(`
        UPDATE sessions
        SET name = ?, kind = ?, created_at = ?,
            updated_at = CASE WHEN pre_edit_updated_at IS NULL THEN ? ELSE updated_at END,
            pre_edit_updated_at = CASE WHEN pre_edit_updated_at IS NULL THEN NULL ELSE ? END, image_count = ?,
            settings_json = ?, excel_info_json = ?, excel_asset_id = ?
        WHERE id = ?
      `);
      const recoveredSessions = new Set<string>();
      const unmarkedNativeEdit = db.prepare(`SELECT 1 FROM edits e JOIN asset_mappings a ON a.asset_id = e.asset_id
        WHERE e.session_id = ? AND a.correlation_key <> ('idb-asset:' || e.asset_id)
          AND NOT EXISTS (SELECT 1 FROM session_backend_children b WHERE b.session_id = e.session_id
            AND b.kind = 'edit' AND b.child_id = e.asset_id) LIMIT 1`);
      const nativeExcel = db.prepare("SELECT 1 FROM asset_mappings WHERE asset_id = ? AND correlation_key <> ?");

      for (const s of snapshot.sessions) {
        snapshotSessionIds.add(s.id);
        const settingsJson = s.settings ? JSON.stringify(s.settings) : null;
        const excelInfoJson = s.excelInfo ? JSON.stringify(s.excelInfo) : null;
        const excelAssetId = s.excelAssetId ?? null;
        const existing = sessionRow.get(s.id) as
          | {
              id: string;
              name: string;
              kind: string;
              created_at: string;
              metadata_updated_at: string;
              image_count: number;
              settings_json: string | null;
              excel_info_json: string | null;
              excel_asset_id: string | null;
            }
          | undefined;
        // 504cbdb did not record ownership. An old import preserved BOTH the
        // source ID and its immutable creation identity; native creation assigns
        // these server-side. Do not claim sessions with evidence of newer
        // parent metadata writes or unexplained links to native assets. Known
        // backend child writes are handled separately at child granularity.
        if (existing && !owned.sessions.has(s.id) && existing.created_at === s.createdAt && existing.kind === s.kind &&
            Date.parse(existing.metadata_updated_at) <= Date.parse(s.updatedAt) &&
            !unmarkedNativeEdit.get(s.id) && (!existing.excel_asset_id || !nativeExcel.get(
              existing.excel_asset_id, migrationCorrelationKeyForAsset(existing.excel_asset_id)))) {
          recoveredSessions.add(s.id);
          owned.sessions.add(s.id);
        }
        if (!existing) {
          const result = insertSession.run(
            s.id,
            s.name,
            s.kind,
            s.createdAt,
            s.updatedAt,
            s.imageCount,
            settingsJson,
            excelInfoJson,
            excelAssetId,
          );
          if (Number(result.changes) > 0) {
            owned.sessions.add(s.id);
            summary.sessionsImported += Number(result.changes);
          }
        } else if (owned.sessions.has(s.id)) {
          // Retry before cutover: the legacy snapshot is authoritative for rows
          // this migration created, so converge them to the latest snapshot.
          if (
            existing.name !== s.name ||
            existing.kind !== s.kind ||
            existing.created_at !== s.createdAt ||
            existing.metadata_updated_at !== s.updatedAt ||
            Number(existing.image_count) !== s.imageCount ||
            existing.settings_json !== settingsJson ||
            existing.excel_info_json !== excelInfoJson ||
            existing.excel_asset_id !== excelAssetId
          ) {
            updateSession.run(
              s.name,
              s.kind,
              s.createdAt,
              s.updatedAt,
              s.updatedAt,
              s.imageCount,
              settingsJson,
              excelInfoJson,
              excelAssetId,
              s.id,
            );
          }
        }
        // Existing row not owned by this migration: unrelated/active backend data, leave untouched.
      }

      // Recover all v1 child keys, not just the intersection with the new
      // snapshot. Untouched obsolete rows must be eligible for removal too.
      for (const id of recoveredSessions) {
        for (const { folder_number } of db.prepare("SELECT folder_number FROM folders WHERE session_id = ?").all(id)) {
          owned.folders.add(pairKey(id, Number(folder_number)));
        }
        for (const { asset_id } of db.prepare("SELECT asset_id FROM edits WHERE session_id = ?").all(id)) {
          owned.edits.add(pairKey(id, String(asset_id)));
        }
      }

      const folderRow = db.prepare("SELECT * FROM folders WHERE session_id = ? AND folder_number = ?");
      const insertFolder = db.prepare(`
        INSERT INTO folders (
          session_id, folder_number, label, address_lines_json, missing_address
        ) VALUES (?, ?, ?, ?, ?)
      `);
      const updateFolder = db.prepare(`
        UPDATE folders SET label = ?, address_lines_json = ?, missing_address = ?
        WHERE session_id = ? AND folder_number = ?
      `);
      const snapshotFolderKeys = new Set<string>();
      const retainedFolder = backendFolderDependency(db);
      for (const f of snapshot.folders) {
        const key = pairKey(f.sessionId, f.folderNumber);
        snapshotFolderKeys.add(key);
        if (!owned.sessions.has(f.sessionId) || backendChild(f.sessionId, "folder", f.folderNumber)) continue;
        const addressJson = JSON.stringify(f.addressLines);
        const missing = f.missingAddress ? 1 : 0;
        const existing = folderRow.get(f.sessionId, f.folderNumber) as
          | { label: string; address_lines_json: string; missing_address: number }
          | undefined;
        if (!existing) {
          insertFolder.run(f.sessionId, f.folderNumber, f.label, addressJson, missing);
          owned.folders.add(key);
          summary.foldersImported++;
        } else if (owned.folders.has(key)) {
          if (
            existing.label !== f.label ||
            existing.address_lines_json !== addressJson ||
            Number(existing.missing_address) !== missing
          ) {
            updateFolder.run(f.label, addressJson, missing, f.sessionId, f.folderNumber);
          }
        }
        // Existing row not owned by this migration: leave untouched.
      }
      for (const key of [...owned.folders]) {
        const [sessionId, folderNumber] = JSON.parse(key) as [string, number];
        if (backendChild(sessionId, "folder", folderNumber)) {
          owned.folders.delete(key);
          continue;
        }
        if (snapshotFolderKeys.has(key) || retainedFolder.get(sessionId, folderNumber)) continue;
        db.prepare("DELETE FROM folders WHERE session_id = ? AND folder_number = ?").run(sessionId, folderNumber);
        owned.folders.delete(key);
      }

      const editRow = db.prepare("SELECT * FROM edits WHERE session_id = ? AND asset_id = ?");
      const insertEdit = db.prepare(`
        INSERT INTO edits (
          session_id, asset_id, item_order, folder_number, timestamp_value, address_lines_json
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      const updateEdit = db.prepare(`
        UPDATE edits
        SET item_order = ?, folder_number = ?, timestamp_value = ?, address_lines_json = ?
        WHERE session_id = ? AND asset_id = ?
      `);
      const snapshotEditKeys = new Set<string>();
      for (const e of snapshot.edits) {
        const key = pairKey(e.sessionId, e.assetId);
        snapshotEditKeys.add(key);
        if (!owned.sessions.has(e.sessionId) || backendChild(e.sessionId, "edit", e.assetId)) continue;
        const addressJson = JSON.stringify(e.addressLines);
        const existing = editRow.get(e.sessionId, e.assetId) as
          | { item_order: number; folder_number: number | null; timestamp_value: string; address_lines_json: string }
          | undefined;
        if (!existing) {
          insertEdit.run(
            e.sessionId,
            e.assetId,
            e.order,
            e.folderNumber,
            e.timestampValue,
            addressJson,
          );
          owned.edits.add(key);
          summary.editsImported++;
        } else if (owned.edits.has(key)) {
          if (
            Number(existing.item_order) !== e.order ||
            (existing.folder_number === null ? null : Number(existing.folder_number)) !== e.folderNumber ||
            existing.timestamp_value !== e.timestampValue ||
            existing.address_lines_json !== addressJson
          ) {
            updateEdit.run(
              e.order,
              e.folderNumber,
              e.timestampValue,
              addressJson,
              e.sessionId,
              e.assetId,
            );
          }
        }
        // Existing row not owned by this migration: leave untouched.
      }
      for (const key of [...owned.edits]) {
        const [sessionId, assetId] = JSON.parse(key) as [string, string];
        if (backendChild(sessionId, "edit", assetId)) {
          owned.edits.delete(key);
          continue;
        }
        if (snapshotEditKeys.has(key)) continue;
        db.prepare("DELETE FROM edits WHERE session_id = ? AND asset_id = ?").run(sessionId, assetId);
        owned.edits.delete(key);
      }

      // Remove migration-owned sessions no longer present in the legacy snapshot.
      // Keep a session if it now contains unrelated child rows added outside migration.
      for (const sessionId of [...owned.sessions]) {
        if (snapshotSessionIds.has(sessionId)) continue;
        const leftoverFolders = db
          .prepare("SELECT folder_number FROM folders WHERE session_id = ?")
          .all(sessionId)
          .map((row) => Number(row.folder_number));
        const leftoverEdits = db
          .prepare("SELECT asset_id FROM edits WHERE session_id = ?")
          .all(sessionId)
          .map((row) => String(row.asset_id));
        const hasUnownedChildren =
          leftoverFolders.some((number) => !owned.folders.has(pairKey(sessionId, number))) ||
          leftoverEdits.some((assetId) => !owned.edits.has(pairKey(sessionId, assetId)));
        if (hasUnownedChildren) continue;
        db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
        owned.sessions.delete(sessionId);
      }

      const upsertAssetMap = db.prepare(`
        INSERT INTO asset_mappings (
          asset_id, photo_id, drive_file_id, kind, file_name, mime_type,
          size_bytes, width, height, upload_state, correlation_key,
          last_error_code, last_error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(asset_id) DO NOTHING
      `);
      const assetMapRow = db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?");
      const updateAssetMap = db.prepare(`
        UPDATE asset_mappings
        SET kind = ?, file_name = ?, mime_type = ?, size_bytes = ?, width = ?, height = ?,
            created_at = ?, updated_at = ?
        WHERE asset_id = ? AND correlation_key = ?
      `);

      for (const asset of snapshot.assets) {
        const correlationKey = migrationCorrelationKeyForAsset(asset.assetId);
        // Never create/refresh/re-link migration metadata while durable Drive cleanup
        // for this asset/correlation key is still pending (covers Excel direct uploads).
        assertNoPendingDriveCleanup(db, correlationKey, asset.assetId);
        const existing = assetMapRow.get(asset.assetId) as
          | {
              asset_id: string;
              photo_id: string | null;
              kind: string;
              file_name: string;
              mime_type: string;
              size_bytes: number;
              width: number;
              height: number;
              created_at: string;
              correlation_key: string;
            }
          | undefined;

        if (!existing) {
          let photoId: string | null = null;
          if (asset.kind === "image") {
            const existingPhoto = repo.getOriginalPhotoByCorrelationKey(correlationKey);
            if (!existingPhoto) {
              // Never overwrite an unrelated photo that happens to use the same id.
              if (repo.getOriginalPhotoById(asset.assetId)) continue;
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
            } else {
              photoId = existingPhoto.id;
            }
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
            owned.assets.add(asset.assetId);
            summary.assetsImported++;
          }
        } else if (existing.correlation_key === correlationKey) {
          // Migration-owned asset mapping (identified durably by its correlation key).
          owned.assets.add(asset.assetId);
          const now = nowIso();
          if (
            existing.kind !== asset.kind ||
            existing.file_name !== asset.fileName ||
            existing.mime_type !== asset.mimeType ||
            Number(existing.size_bytes) !== asset.size ||
            Number(existing.width) !== asset.width ||
            Number(existing.height) !== asset.height ||
            existing.created_at !== asset.createdAt
          ) {
            updateAssetMap.run(
              asset.kind,
              asset.fileName,
              asset.mimeType,
              asset.size,
              asset.width,
              asset.height,
              asset.createdAt,
              now,
              asset.assetId,
              correlationKey,
            );
          }
          if (asset.kind === "image" && existing.photo_id) {
            const photo = repo.getOriginalPhotoById(String(existing.photo_id));
            if (
              photo &&
              photo.correlationKey === correlationKey &&
              (photo.mimeType !== asset.mimeType ||
                photo.sizeBytes !== asset.size ||
                photo.width !== asset.width ||
                photo.height !== asset.height)
            ) {
              db.prepare(
                `UPDATE original_photos
                 SET mime_type = ?, size_bytes = ?, width = ?, height = ?, updated_at = ?
                 WHERE id = ? AND correlation_key = ?`,
              ).run(asset.mimeType, asset.size, asset.width, asset.height, now, photo.id, correlationKey);
            }
          }
        }
        // Existing row not owned by this migration: leave untouched.
      }

      saveMigrationState(db, {
        version: 1,
        status: "in_progress",
        verifiedSnapshotHash: null,
        owned: {
          sessions: [...owned.sessions],
          folders: [...owned.folders],
          edits: [...owned.edits],
          assets: [...owned.assets],
        },
      });
    });
  }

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
    // Only touch mappings owned by this migration; unrelated active rows stay untouched.
    if (!owned.assets.has(asset.assetId) || mapRow.correlation_key !== migrationCorrelationKeyForAsset(asset.assetId)) {
      continue;
    }

    if (mapRow.upload_state === "completed" && mapRow.drive_file_id) {
      summary.assetsSkippedAlreadyUploaded++;
      continue;
    }

    // Finalized/cut-over rows are frozen: never upload or mutate after finalization.
    if (locked) continue;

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
           WHERE asset_id = ? AND correlation_key = ?`,
        ).run(photo.id, photo.driveFileId, "completed", nowIso(), asset.assetId, mapRow.correlation_key);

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
           WHERE asset_id = ? AND correlation_key = ?`,
        ).run(driveFileId, nowIso(), asset.assetId, mapRow.correlation_key);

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
         WHERE asset_id = ? AND correlation_key = ?`,
      ).run(
        code === "remote_file_missing" ? "missing_remote" : "failed",
        code,
        typed.message,
        nowIso(),
        asset.assetId,
        mapRow.correlation_key,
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

function targetFingerprint(db: DatabaseSync, sessionIds: string[], assetIds: string[]): string {
  // Keep the v3 serialized shape when no child-write records exist.
  const session = db.prepare(`SELECT id, name, kind, created_at, updated_at, image_count, settings_json,
    excel_info_json, excel_asset_id FROM sessions WHERE id = ?`);
  const edits = db.prepare("SELECT * FROM edits WHERE session_id = ? ORDER BY asset_id");
  const folders = db.prepare("SELECT * FROM folders WHERE session_id = ? ORDER BY folder_number");
  const changes = db.prepare("SELECT kind, child_id FROM session_backend_children WHERE session_id = ? ORDER BY kind, child_id");
  const mapping = db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?");
  const photo = db.prepare("SELECT * FROM original_photos WHERE id = ?");
  return createHash("sha256").update(JSON.stringify([
    sessionIds.map((id) => {
      const writes = changes.all(id);
      return [id, session.get(id), edits.all(id), folders.all(id), ...(writes.length ? [writes] : [])];
    }),
    assetIds.map((id) => {
      const row = mapping.get(id);
      return [id, row, typeof row?.photo_id === "string" ? photo.get(row.photo_id) : null];
    }),
  ])).digest("hex");
}

/** Acknowledge exactly the verified source and destination before local deletion. */
export function finalizeMigrationCutover(
  snapshotHash: string,
  targetRevision: string,
  db: DatabaseSync,
): LegacyMigrationState {
  return withTransaction(db, () => {
    const state = readMigrationState(db);
    const target = state.verifiedTarget;
    if (state.status === "in_progress" || state.verifiedSnapshotHash !== snapshotHash || !target || target.hash !== targetRevision ||
        targetFingerprint(db, target.sessionIds, target.assetIds) !== target.hash) {
      throw new PersistenceError(
        "conflict",
        "Dữ liệu đích đã thay đổi hoặc chưa được xác minh. Hãy thử di chuyển lại.",
      );
    }
    if (state.status !== "finalized") saveMigrationState(db, { ...state, status: "finalized" });
    return readMigrationState(db);
  });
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
  const snapshotHash = migrationSnapshotHash(snapshot);
  const storedState = readMigrationState(db);
  const targetSessionIds = snapshot.sessions.map(({ id }) => id).sort();
  const targetAssetIds = snapshot.assets.map(({ assetId }) => assetId).sort();
  // Drive reads are async. The rows used by verification must stay unchanged
  // across those awaits as well as between verification and finalization.
  const targetHash = targetFingerprint(db, targetSessionIds, targetAssetIds);
  let metadataMismatches = 0;
  let checkedDriveFiles = 0;
  let readableDriveFiles = 0;

  // Cutover guard: only after explicit finalization is the migrated data active
  // backend data that a different legacy snapshot must not be cleared against.
  // A merely verified-but-not-finalized snapshot may still change while IndexedDB
  // remains alive (read-side recheck failure), so that retry is allowed.
  if (
    storedState.status === "finalized" &&
    storedState.verifiedSnapshotHash &&
    storedState.verifiedSnapshotHash !== snapshotHash
  ) {
    metadataMismatches++;
    issues.push({
      category: "metadata",
      message: "Chuyển đổi đã hoàn tất cho bản dữ liệu cũ khác; giữ nguyên dữ liệu hiện tại.",
    });
  }

  // Scope counts to this browser snapshot; other browsers may already use this SQLite DB.
  const sessionById = db.prepare("SELECT *, COALESCE(pre_edit_updated_at, updated_at) AS metadata_updated_at FROM sessions WHERE id = ?");
  const folderById = db.prepare("SELECT * FROM folders WHERE session_id = ? AND folder_number = ?");
  const assetById = db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?");
  const photoById = db.prepare("SELECT * FROM original_photos WHERE id = ?");
  const ownedSessions = new Set(storedState.owned.sessions);
  const backendChild = backendChildLookup(db);
  const preserved = (id: string, kind: "folder" | "edit", key: string | number) => ownedSessions.has(id) && backendChild(id, kind, key);
  const retainedFolder = backendFolderDependency(db);
  const sourceFolderKeys = new Set(snapshot.folders.map(({ sessionId, folderNumber }) => pairKey(sessionId, folderNumber)));
  const liveEdits = db.prepare("SELECT asset_id, folder_number FROM edits WHERE session_id = ?");
  const liveFolders = db.prepare("SELECT folder_number FROM folders WHERE session_id = ?");
  const sourceSessionIds = new Set(snapshot.sessions.map(({ id }) => id));
  const sqliteSessions = snapshot.sessions.filter(({ id }) => sessionById.get(id)).length;
  const assetRows = snapshot.assets.map(({ assetId }) => assetById.get(assetId)).filter((row) => row !== undefined);
  const sqliteAssetMaps = assetRows.length;
  const sqlitePhotos = assetRows.filter(({ photo_id }) => typeof photo_id === "string" && photoById.get(photo_id)).length;
  // Report actual counts; require exact parity for the source-managed subset.
  // A backend-owned row (including a tombstone) takes precedence by key.
  const sourceEdits = snapshot.edits.filter((e) => !preserved(e.sessionId, "edit", e.assetId));
  const sourceFolders = snapshot.folders.filter((f) => !preserved(f.sessionId, "folder", f.folderNumber));
  let sqliteEdits = 0, sqliteFolders = 0, managedEdits = 0, managedFolders = 0;
  for (const { id } of snapshot.sessions) {
    for (const { asset_id, folder_number } of liveEdits.all(id)) {
      sqliteEdits++;
      if (!preserved(id, "edit", String(asset_id))) managedEdits++;
      else if (folder_number !== null && !folderById.get(id, folder_number)) {
        issues.push({ category: "orphan", id: String(asset_id), message: "Edit backend tham chiếu thư mục không tồn tại." });
      }
    }
    for (const { folder_number } of liveFolders.all(id)) {
      sqliteFolders++;
      const number = Number(folder_number);
      if (preserved(id, "folder", number)) continue;
      if (ownedSessions.has(id) && !sourceFolderKeys.has(pairKey(id, number)) && retainedFolder.get(id, number)) continue;
      managedFolders++;
    }
  }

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
  if (managedEdits !== sourceEdits.length) {
    issues.push({
      category: "count",
      message: `Số lượng edits thuộc nguồn lệch: nguồn=${sourceEdits.length}, SQLite=${managedEdits}.`,
    });
  }
  if (managedFolders !== sourceFolders.length) {
    issues.push({
      category: "count",
      message: `Số lượng folders thuộc nguồn lệch: nguồn=${sourceFolders.length}, SQLite=${managedFolders}.`,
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
  function mismatch(id: string, message: string) {
    metadataMismatches++;
    issues.push({ category: "metadata", id, message });
  }

  const sourceAssets = new Map(snapshot.assets.map((asset) => [asset.assetId, asset.kind]));
  for (const session of snapshot.sessions) {
    const row = sessionById.get(session.id);
    if (!row || row.name !== session.name || row.kind !== session.kind || row.image_count !== session.imageCount ||
        row.created_at !== session.createdAt || row.metadata_updated_at !== session.updatedAt ||
        row.settings_json !== (session.settings ? JSON.stringify(session.settings) : null) ||
        row.excel_info_json !== (session.excelInfo ? JSON.stringify(session.excelInfo) : null) ||
        row.excel_asset_id !== (session.excelAssetId ?? null)) mismatch(session.id, "Metadata phiên không khớp dữ liệu nguồn.");
    if (session.excelAssetId && sourceAssets.get(session.excelAssetId) !== "excel") {
      issues.push({ category: "orphan", id: session.excelAssetId, message: "Phiên tham chiếu Excel không có trong nguồn." });
    }
  }
  for (const folder of sourceFolders) {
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
  for (const e of sourceEdits) {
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

  if (!issues.length) {
    withTransaction(db, () => {
      const current = readMigrationState(db);
      if (targetFingerprint(db, targetSessionIds, targetAssetIds) !== targetHash ||
          (current.status === "finalized" && current.verifiedSnapshotHash !== snapshotHash)) {
        mismatch("target", "Dữ liệu đích đã thay đổi trong lúc xác minh. Hãy thử lại.");
        return;
      }
      // Never downgrade a finalized marker. Refresh the target only after a
      // successful full verification, including a retry after a lost ACK.
      saveMigrationState(db, {
        ...current,
        status: current.status === "finalized" ? "finalized" : "verified",
        verifiedSnapshotHash: snapshotHash,
        verifiedTarget: { hash: targetHash, sessionIds: targetSessionIds, assetIds: targetAssetIds },
      });
    });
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
    targetRevision: ok ? targetHash : null,
  };
}
