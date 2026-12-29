import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { AssetMetadata, AssetRecord, CreateSessionInput, EditRecord, FolderRecord, SessionPatch, SessionRecord } from "../types/session";
import { sessionContentKey } from "./contentFingerprint";
import type { DriveAdapter } from "./driveAdapter";
import { PersistenceError, toPersistenceError } from "./persistenceErrors";
import { assertNoPendingDriveCleanup, withTransaction } from "./sqliteDb";

type Row = Record<string, SQLOutputValue>;
const now = () => new Date().toISOString();
const encode = (value: object | null | undefined) => value ? JSON.stringify(value) : null;
const decode = <T>(value: SQLOutputValue): T => JSON.parse(String(value));
export const sessionAssetKey = (id: string) => `session-asset:${id}`;
const LEGACY_ASSET_PROBE_LIMIT = 4;

function session(row: Row): SessionRecord {
  return {
    id: String(row.id), name: String(row.name), kind: row.kind as SessionRecord["kind"],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), imageCount: Number(row.image_count),
    settings: decode(row.settings_json), excelInfo: decode(row.excel_info_json), excelAssetId: row.excel_asset_id as string | null,
  };
}

// Share in-flight uploads across requests to the same single-user server process.
const server = globalThis as typeof globalThis & {
  photoOverlaySessionUploads?: WeakMap<DatabaseSync, Map<string, Promise<void>>>;
  photoOverlayCleanupDrains?: WeakMap<DatabaseSync, Promise<void>>;
};

export class SqliteSessionRepository {
  constructor(private readonly db: DatabaseSync) {}

  createSession(input: CreateSessionInput): SessionRecord {
    const id = randomUUID();
    const timestamp = now();
    this.db.prepare(`INSERT INTO sessions (id, name, kind, created_at, updated_at, image_count,
      settings_json, excel_info_json, excel_asset_id) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`)
      .run(id, input.name, input.kind, timestamp, timestamp, encode(input.settings), encode(input.excelInfo), input.excelAssetId ?? null);
    return this.getSession(id)!;
  }

  listSessions(): SessionRecord[] {
    return this.db.prepare("SELECT * FROM sessions ORDER BY updated_at DESC, id DESC").all().map(session);
  }

  getSession(id: string): SessionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    return row ? session(row) : undefined;
  }

  updateSession(id: string, patch: SessionPatch): SessionRecord | undefined {
    return withTransaction(this.db, () => {
      const existing = this.getSession(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...patch, updatedAt: now() };
      this.db.prepare(`UPDATE sessions SET name = ?, image_count = ?, settings_json = ?, excel_info_json = ?,
        excel_asset_id = ?, updated_at = ?, pre_edit_updated_at = NULL WHERE id = ?`).run(updated.name, updated.imageCount, encode(updated.settings),
        encode(updated.excelInfo), updated.excelAssetId ?? null, updated.updatedAt, id);
      if (existing.excelAssetId && existing.excelAssetId !== updated.excelAssetId) this.enqueueOrphan(existing.excelAssetId);
      return updated;
    });
  }

  async deleteSession(id: string, drive: () => DriveAdapter): Promise<void> {
    withTransaction(this.db, () => {
      const existing = this.getSession(id);
      if (!existing) return;
      const assets = new Set(this.listEdits(id).map((edit) => edit.assetId));
      if (existing.excelAssetId) assets.add(existing.excelAssetId);
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
      for (const assetId of assets) this.enqueueOrphan(assetId);
    });
    await this.drainCleanupJobs(drive);
  }

  upsertEdit(edit: EditRecord): void {
    withTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO edits (session_id, asset_id, item_order, folder_number, timestamp_value, address_lines_json)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, asset_id) DO UPDATE SET item_order = excluded.item_order,
        folder_number = excluded.folder_number, timestamp_value = excluded.timestamp_value, address_lines_json = excluded.address_lines_json`)
        .run(edit.sessionId, edit.assetId, edit.order, edit.folderNumber, edit.timestampValue, JSON.stringify(edit.addressLines));
      this.markBackendChild(edit.sessionId, "edit", edit.assetId);
      // Keep the session's recency for the UI, but distinguish this child-only
      // write from a PATCH to the session's own metadata during v1 recovery.
      this.db.prepare(`UPDATE sessions SET pre_edit_updated_at = COALESCE(pre_edit_updated_at, updated_at),
        updated_at = ? WHERE id = ?`).run(now(), edit.sessionId);
    });
  }

  listEdits(id: string): EditRecord[] {
    return this.db.prepare("SELECT * FROM edits WHERE session_id = ? ORDER BY item_order, asset_id").all(id).map((row) => ({
      sessionId: id, assetId: String(row.asset_id), order: Number(row.item_order), folderNumber: row.folder_number as number | null,
      timestampValue: String(row.timestamp_value), addressLines: decode(row.address_lines_json),
    }));
  }

  deleteEdit(id: string, assetId: string): void {
    withTransaction(this.db, () => {
      const removed = this.db.prepare("DELETE FROM edits WHERE session_id = ? AND asset_id = ?").run(id, assetId);
      // Even a repeated DELETE is authoritative if the session still exists.
      this.markBackendChild(id, "edit", assetId);
      if (removed.changes) this.enqueueOrphan(assetId);
    });
  }

  private markBackendChild(sessionId: string, kind: "folder" | "edit", childId: string | number): void {
    // Migration writes never set these marks. A mark with no edit row is a
    // tombstone, so retries cannot resurrect a backend deletion.
    this.db.prepare(`INSERT OR IGNORE INTO session_backend_children (session_id, kind, child_id)
      SELECT id, ?, ? FROM sessions WHERE id = ?`).run(kind, String(childId), sessionId);
  }

  private enqueueOrphan(assetId: string): void {
    // A migrated image is a separately reusable OriginalPhoto, not a session-only file.
    const row = this.db.prepare(`SELECT drive_file_id, COALESCE(content_key, correlation_key) AS remote_key FROM asset_mappings
      WHERE asset_id = ? AND photo_id IS NULL AND drive_file_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM edits WHERE asset_id = ?)
      AND NOT EXISTS (SELECT 1 FROM sessions WHERE excel_asset_id = ?)`).get(assetId, assetId, assetId);
    if (!row) return;
    // Slots (even in different folders of one session) keep separate edit IDs,
    // but can share the same Drive bytes. Retiring one must not retire the file.
    this.db.prepare("DELETE FROM asset_mappings WHERE asset_id = ?").run(assetId);
    if (this.db.prepare("SELECT 1 FROM asset_mappings WHERE drive_file_id = ?").get(row.drive_file_id)) return;
    this.db.prepare(`INSERT INTO cleanup_jobs (drive_file_id, asset_id, correlation_key, status)
      VALUES (?, ?, ?, 'pending') ON CONFLICT(drive_file_id) DO UPDATE SET
      status = 'pending', asset_id = excluded.asset_id, correlation_key = excluded.correlation_key`)
      .run(row.drive_file_id, assetId, row.remote_key);
  }

  async drainCleanupJobs(drive: () => DriveAdapter): Promise<void> {
    const drains = server.photoOverlayCleanupDrains ??= new WeakMap();
    const ongoing = drains.get(this.db);
    if (ongoing) return ongoing;
    const draining = Promise.resolve().then(() => this.runCleanupJobs(drive));
    drains.set(this.db, draining);
    try { await draining; } finally { drains.delete(this.db); }
  }

  private async runCleanupJobs(drive: () => DriveAdapter): Promise<void> {
    const referenced = this.db.prepare(`SELECT 1 FROM original_photos
      WHERE drive_file_id = ? OR correlation_key = ?
      UNION ALL SELECT 1 FROM asset_mappings AS a
      WHERE (a.drive_file_id = ? OR COALESCE(a.content_key, a.correlation_key) = ?) AND (
        a.photo_id IS NOT NULL OR EXISTS (SELECT 1 FROM edits WHERE asset_id = a.asset_id)
        OR EXISTS (SELECT 1 FROM sessions WHERE excel_asset_id = a.asset_id)
      ) LIMIT 1`);
    const attempt = this.db.prepare("UPDATE cleanup_jobs SET attempts = attempts + 1 WHERE drive_file_id = ?");
    const complete = this.db.prepare("UPDATE cleanup_jobs SET status = 'completed', last_error = NULL WHERE drive_file_id = ?");
    const failure = this.db.prepare("UPDATE cleanup_jobs SET last_error = ? WHERE drive_file_id = ?");
    let adapter: DriveAdapter | undefined;
    for (const row of this.db.prepare("SELECT drive_file_id, correlation_key FROM cleanup_jobs WHERE status = 'pending' ORDER BY rowid").all()) {
      const id = String(row.drive_file_id);
      const key = String(row.correlation_key);
      if (referenced.get(id, key, id, key)) continue;
      attempt.run(id);
      try {
        adapter ??= drive();
        await adapter.deleteOriginal(id);
      } catch (error) {
        const typed = toPersistenceError(error, "transient_network", "dọn tệp phiên trên Drive");
        if (typed.code !== "remote_file_missing") {
          failure.run(`${typed.code}: ${typed.message}`, id);
          continue;
        }
      }
      complete.run(id);
    }
  }

  upsertFolder(folder: FolderRecord): void {
    withTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO folders (session_id, folder_number, label, address_lines_json, missing_address)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, folder_number) DO UPDATE SET label = excluded.label,
        address_lines_json = excluded.address_lines_json, missing_address = excluded.missing_address`)
        .run(folder.sessionId, folder.folderNumber, folder.label, JSON.stringify(folder.addressLines), Number(folder.missingAddress));
      this.markBackendChild(folder.sessionId, "folder", folder.folderNumber);
    });
  }

  listFolders(id: string): FolderRecord[] {
    return this.db.prepare("SELECT * FROM folders WHERE session_id = ? ORDER BY folder_number").all(id).map((row) => ({
      sessionId: id, folderNumber: Number(row.folder_number), label: String(row.label),
      addressLines: decode(row.address_lines_json), missingAddress: Boolean(row.missing_address),
    }));
  }

  async saveAssetMap(asset: AssetRecord, drive: DriveAdapter, contentKey?: string): Promise<void> {
    const key = contentKey ?? sessionAssetKey(asset.assetId);
    const byDatabase = server.photoOverlaySessionUploads ??= new WeakMap();
    let uploads = byDatabase.get(this.db);
    if (!uploads) byDatabase.set(this.db, uploads = new Map());
    // Wait for the shared upload, then still persist this request's own ID.
    while (uploads.has(key)) await uploads.get(key);
    const upload = this.uploadAsset(asset, contentKey, drive);
    uploads.set(key, upload);
    try {
      await upload;
    } finally {
      uploads.delete(key);
    }
  }

  private async matchesLegacyBytes(asset: AssetRecord, key: string, drive: DriveAdapter, driveId: string): Promise<boolean> {
    const { bytes } = await drive.downloadOriginal(driveId);
    return bytes.byteLength === asset.size &&
      await sessionContentKey(new Blob([Uint8Array.from(bytes)]), asset.mimeType, asset.kind) === key;
  }

  private backfillLegacyAsset(id: string, driveId: string, key: string): boolean {
    // The file may have been retired during the Drive read. Never relink it or
    // mutate a different mapping, even if another request reused this asset ID.
    if (this.db.prepare("SELECT 1 FROM cleanup_jobs WHERE drive_file_id = ? AND status = 'pending'").get(driveId)) return false;
    return Boolean(this.db.prepare(`UPDATE asset_mappings SET content_key = ?
      WHERE asset_id = ? AND correlation_key = ? AND drive_file_id = ? AND upload_state = 'completed'
        AND (content_key IS NULL OR content_key = ?)`).run(key, id, sessionAssetKey(id), driveId, key).changes);
  }

  private async uploadAsset(asset: AssetRecord, contentKey: string | undefined, drive: DriveAdapter): Promise<void> {
    const { assetId } = asset;
    const rowKey = sessionAssetKey(assetId);
    const key = contentKey ?? rowKey;
    assertNoPendingDriveCleanup(this.db, key, assetId);
    this.db.prepare(`INSERT INTO asset_mappings (asset_id, kind, file_name, mime_type, size_bytes,
      width, height, upload_state, correlation_key, created_at, updated_at, content_key) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      ON CONFLICT(asset_id) DO NOTHING`).run(assetId, asset.kind, asset.fileName, asset.mimeType, asset.size,
      asset.width, asset.height, rowKey, asset.createdAt, now(), contentKey ?? null);
    const row = this.db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?").get(assetId)!;
    const conflict = () => new PersistenceError("conflict", "Mã tài sản đã được dùng cho một tệp khác.");
    if (row.correlation_key !== rowKey || row.kind !== asset.kind ||
        row.size_bytes !== asset.size || row.mime_type !== asset.mimeType) {
      throw conflict();
    }
    if (contentKey && row.content_key === null && row.upload_state === "completed" && typeof row.drive_file_id === "string") {
      if (!await this.matchesLegacyBytes(asset, contentKey, drive, row.drive_file_id)) throw conflict();
      assertNoPendingDriveCleanup(this.db, contentKey, assetId);
      if (!this.backfillLegacyAsset(assetId, row.drive_file_id, contentKey)) throw conflict();
      return;
    }
    if (row.content_key !== (contentKey ?? null)) throw conflict();
    if (row.upload_state === "completed" && row.drive_file_id) return;
    this.db.prepare("UPDATE asset_mappings SET upload_state = 'uploading', updated_at = ? WHERE asset_id = ?").run(now(), assetId);
    try {
      const mapped = contentKey ? this.db.prepare(`SELECT drive_file_id FROM asset_mappings
        WHERE content_key = ? AND upload_state = 'completed' AND drive_file_id IS NOT NULL LIMIT 1`).get(contentKey) : undefined;
      let existing = mapped ? { driveFileId: String(mapped.drive_file_id) } : undefined;
      if (!existing && contentKey) {
        // Only v2 session-upload mappings with the same metadata are candidates.
        // Bound Drive I/O; unreadable or unprobed candidates do not prevent upload.
        const candidates = this.db.prepare(`SELECT asset_id, drive_file_id FROM asset_mappings
          WHERE content_key IS NULL AND upload_state = 'completed' AND drive_file_id IS NOT NULL
            AND correlation_key = ('session-asset:' || asset_id) AND kind = ? AND size_bytes = ? AND mime_type = ?
          ORDER BY updated_at DESC, asset_id LIMIT ?`).all(asset.kind, asset.size, asset.mimeType, LEGACY_ASSET_PROBE_LIMIT);
        for (const candidate of candidates) {
          const driveFileId = String(candidate.drive_file_id);
          if (!await this.matchesLegacyBytes(asset, contentKey, drive, driveFileId).catch(() => false)) continue;
          assertNoPendingDriveCleanup(this.db, key, assetId);
          if (this.backfillLegacyAsset(String(candidate.asset_id), driveFileId, contentKey)) {
            existing = { driveFileId };
            break;
          }
        }
      }
      existing ??= (await drive.findByCorrelationKey?.(key)) ?? undefined;
      assertNoPendingDriveCleanup(this.db, key, assetId);
      const { driveFileId } = existing ?? await drive.uploadOriginal({
        bytes: new Uint8Array(await asset.blob.arrayBuffer()), mimeType: asset.mimeType, fileName: asset.fileName, correlationKey: key,
      });
      this.db.prepare(`UPDATE asset_mappings SET drive_file_id = ?, upload_state = 'completed',
        last_error_code = NULL, last_error_message = NULL, updated_at = ? WHERE asset_id = ?`).run(driveFileId, now(), assetId);
    } catch (error) {
      const typed = toPersistenceError(error, "transient_network", "tải tệp phiên lên Drive");
      this.db.prepare(`UPDATE asset_mappings SET upload_state = 'failed', last_error_code = ?, last_error_message = ?,
        updated_at = ? WHERE asset_id = ?`).run(typed.code, typed.message, now(), assetId);
      throw typed;
    }
  }

  async getAssetBlob(assetId: string, drive: () => DriveAdapter): Promise<{ metadata: AssetMetadata; bytes: Uint8Array } | undefined> {
    const row = this.db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?").get(assetId);
    if (!row) return undefined;
    if (row.upload_state !== "completed" || !row.drive_file_id) {
      throw new PersistenceError("conflict", "Tệp phiên chưa được tải lên hoàn tất.");
    }
    const { bytes } = await drive().downloadOriginal(String(row.drive_file_id));
    return { bytes, metadata: {
      assetId, kind: row.kind as AssetMetadata["kind"], fileName: String(row.file_name), mimeType: String(row.mime_type),
      size: Number(row.size_bytes), width: Number(row.width), height: Number(row.height), createdAt: String(row.created_at),
    } };
  }
}
