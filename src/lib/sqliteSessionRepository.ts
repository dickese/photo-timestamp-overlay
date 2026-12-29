import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { AssetMetadata, AssetRecord, CreateSessionInput, EditRecord, FolderRecord, SessionPatch, SessionRecord } from "../types/session";
import type { DriveAdapter } from "./driveAdapter";
import { PersistenceError, toPersistenceError } from "./persistenceErrors";
import { withTransaction } from "./sqliteDb";

type Row = Record<string, SQLOutputValue>;
const now = () => new Date().toISOString();
const encode = (value: object | null | undefined) => value ? JSON.stringify(value) : null;
const decode = <T>(value: SQLOutputValue): T => JSON.parse(String(value));
export const sessionAssetKey = (id: string) => `session-asset:${id}`;

function session(row: Row): SessionRecord {
  return {
    id: String(row.id), name: String(row.name), kind: row.kind as SessionRecord["kind"],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), imageCount: Number(row.image_count),
    settings: decode(row.settings_json), excelInfo: decode(row.excel_info_json), excelAssetId: row.excel_asset_id as string | null,
  };
}

// Share in-flight uploads across requests to the same single-user server process.
const server = globalThis as typeof globalThis & { photoOverlaySessionUploads?: WeakMap<DatabaseSync, Map<string, Promise<void>>> };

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
    const existing = this.getSession(id);
    if (!existing) return undefined;
    const updated = { ...existing, ...patch, updatedAt: now() };
    this.db.prepare(`UPDATE sessions SET name = ?, image_count = ?, settings_json = ?, excel_info_json = ?,
      excel_asset_id = ?, updated_at = ? WHERE id = ?`).run(updated.name, updated.imageCount, encode(updated.settings),
      encode(updated.excelInfo), updated.excelAssetId ?? null, updated.updatedAt, id);
    return updated;
  }

  async deleteSession(id: string, drive: () => DriveAdapter): Promise<void> {
    const existing = this.getSession(id);
    if (!existing) return;
    const assets = new Set(this.listEdits(id).map((edit) => edit.assetId));
    if (existing.excelAssetId) assets.add(existing.excelAssetId);
    // Keep migrated original photos (which are reusable independently in compositions).
    const orphan = this.db.prepare(`SELECT drive_file_id FROM asset_mappings AS a
      WHERE asset_id = ? AND photo_id IS NULL AND upload_state = 'completed'
      AND NOT EXISTS (SELECT 1 FROM edits WHERE asset_id = a.asset_id AND session_id <> ?)
      AND NOT EXISTS (SELECT 1 FROM sessions WHERE excel_asset_id = a.asset_id AND id <> ?)`);
    const pending = [...assets].flatMap((assetId) => {
      const row = orphan.get(assetId, id, id);
      return row?.drive_file_id ? [{ assetId, driveFileId: String(row.drive_file_id) }] : [];
    });
    const adapter = pending.length ? drive() : null;
    withTransaction(this.db, () => {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
      const remove = this.db.prepare("DELETE FROM asset_mappings WHERE asset_id = ?");
      for (const asset of pending) remove.run(asset.assetId);
    });
    for (const asset of pending) {
      try {
        await adapter!.deleteOriginal(asset.driveFileId);
      } catch (error) {
        if (!(error instanceof PersistenceError && error.code === "remote_file_missing")) throw error;
      }
    }
  }

  upsertEdit(edit: EditRecord): void {
    withTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO edits (session_id, asset_id, item_order, folder_number, timestamp_value, address_lines_json)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, asset_id) DO UPDATE SET item_order = excluded.item_order,
        folder_number = excluded.folder_number, timestamp_value = excluded.timestamp_value, address_lines_json = excluded.address_lines_json`)
        .run(edit.sessionId, edit.assetId, edit.order, edit.folderNumber, edit.timestampValue, JSON.stringify(edit.addressLines));
      this.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now(), edit.sessionId);
    });
  }

  listEdits(id: string): EditRecord[] {
    return this.db.prepare("SELECT * FROM edits WHERE session_id = ? ORDER BY item_order, asset_id").all(id).map((row) => ({
      sessionId: id, assetId: String(row.asset_id), order: Number(row.item_order), folderNumber: row.folder_number as number | null,
      timestampValue: String(row.timestamp_value), addressLines: decode(row.address_lines_json),
    }));
  }

  deleteEdit(id: string, assetId: string): void {
    this.db.prepare("DELETE FROM edits WHERE session_id = ? AND asset_id = ?").run(id, assetId);
  }

  upsertFolder(folder: FolderRecord): void {
    this.db.prepare(`INSERT INTO folders (session_id, folder_number, label, address_lines_json, missing_address)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, folder_number) DO UPDATE SET label = excluded.label,
      address_lines_json = excluded.address_lines_json, missing_address = excluded.missing_address`)
      .run(folder.sessionId, folder.folderNumber, folder.label, JSON.stringify(folder.addressLines), Number(folder.missingAddress));
  }

  listFolders(id: string): FolderRecord[] {
    return this.db.prepare("SELECT * FROM folders WHERE session_id = ? ORDER BY folder_number").all(id).map((row) => ({
      sessionId: id, folderNumber: Number(row.folder_number), label: String(row.label),
      addressLines: decode(row.address_lines_json), missingAddress: Boolean(row.missing_address),
    }));
  }

  async saveAssetMap(asset: AssetRecord, drive: DriveAdapter): Promise<void> {
    const key = sessionAssetKey(asset.assetId);
    const byDatabase = server.photoOverlaySessionUploads ??= new WeakMap();
    let uploads = byDatabase.get(this.db);
    if (!uploads) byDatabase.set(this.db, uploads = new Map());
    const active = uploads.get(key);
    if (active) return active;
    const upload = this.uploadAsset(asset, key, drive);
    uploads.set(key, upload);
    try {
      await upload;
    } finally {
      uploads.delete(key);
    }
  }

  private async uploadAsset(asset: AssetRecord, key: string, drive: DriveAdapter): Promise<void> {
    const { assetId } = asset;
    this.db.prepare(`INSERT INTO asset_mappings (asset_id, kind, file_name, mime_type, size_bytes,
      width, height, upload_state, correlation_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
      ON CONFLICT(asset_id) DO NOTHING`).run(assetId, asset.kind, asset.fileName, asset.mimeType, asset.size,
      asset.width, asset.height, key, asset.createdAt, now());
    const row = this.db.prepare("SELECT * FROM asset_mappings WHERE asset_id = ?").get(assetId)!;
    if (row.correlation_key !== key || row.kind !== asset.kind || row.size_bytes !== asset.size || row.mime_type !== asset.mimeType) {
      throw new PersistenceError("conflict", "Mã tài sản đã được dùng cho một tệp khác.");
    }
    if (row.upload_state === "completed" && row.drive_file_id) return;
    this.db.prepare("UPDATE asset_mappings SET upload_state = 'uploading', updated_at = ? WHERE asset_id = ?").run(now(), assetId);
    try {
      const existing = await drive.findByCorrelationKey?.(key);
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
