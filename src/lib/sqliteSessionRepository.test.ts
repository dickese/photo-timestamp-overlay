import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionContentKey } from "./contentFingerprint";
import { FakeDriveAdapter } from "./driveAdapter";
import { PersistenceError } from "./persistenceErrors";
import { PersistenceRepository } from "./persistenceRepository";
import { openDatabase } from "./sqliteDb";
import { SqliteSessionRepository } from "./sqliteSessionRepository";
import type { AssetRecord, EditRecord } from "../types/session";

const edit = (sessionId: string, assetId: string, order = 0): EditRecord => ({
  sessionId, assetId, order, folderNumber: null, timestampValue: "2026-01-01T08:00:00", addressLines: ["1 A", "B", "C"],
});
const asset = (assetId: string, blob = new Blob(["original"], { type: "image/jpeg" })): AssetRecord => ({
  assetId, blob, mimeType: blob.type, fileName: `${assetId}.jpg`, size: blob.size, width: 960, height: 1280,
  kind: "image", createdAt: "2026-12-24T00:00:00.000Z",
});

describe("SQLite and Drive sessions", () => {
  let directory: string;
  let db: DatabaseSync;
  let repo: SqliteSessionRepository;
  let drive: FakeDriveAdapter;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "photo-sessions-"));
    db = openDatabase(join(directory, "sessions.sqlite"));
    repo = new SqliteSessionRepository(db);
    drive = new FakeDriveAdapter();
  });
  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("stores asset bytes separately and restores session metadata, edits and folders after reopen", async () => {
    const { id } = repo.createSession({ kind: "batch", name: "Test", settings: { enabled: true } });
    const original = asset("img");
    await Promise.all([repo.saveAssetMap(original, drive), repo.saveAssetMap(original, drive)]);
    repo.upsertEdit(edit(id, "img", 3));
    repo.upsertFolder({ sessionId: id, folderNumber: 2, label: "2", addressLines: ["A", "B", "C"], missingAddress: false });
    repo.updateSession(id, { imageCount: 1 });
    db.close();
    db = openDatabase(join(directory, "sessions.sqlite"));
    repo = new SqliteSessionRepository(db);
    expect(repo.listSessions()[0]).toMatchObject({ id, name: "Test", imageCount: 1, settings: { enabled: true } });
    expect(repo.getSession(id)?.kind).toBe("batch");
    expect(repo.listEdits(id)).toEqual([edit(id, "img", 3)]);
    expect(repo.listFolders(id)[0]).toMatchObject({ folderNumber: 2 });
    const stored = await repo.getAssetBlob("img", () => drive);
    expect(stored?.metadata).toMatchObject({ size: original.size, fileName: "img.jpg", width: 960 });
    expect(Buffer.from(stored!.bytes).toString()).toBe("original");
    repo.upsertEdit({ ...edit(id, "img"), timestampValue: "2026-02-02T09:30:00", addressLines: ["X", "Y", "Z"] });
    expect(repo.listEdits(id)[0]).toMatchObject({ timestampValue: "2026-02-02T09:30:00", addressLines: ["X", "Y", "Z"] });
    await repo.saveAssetMap(original, drive);
    expect(drive.uploadCalls).toBe(1);
    expect((await repo.getAssetBlob("img", () => drive))?.metadata.createdAt).toBe(original.createdAt);
    repo.deleteEdit(id, "img");
    expect(repo.listEdits(id)).toEqual([]);
  });

  it("cascades session deletions but keeps shared originals until the last reference is gone", async () => {
    const first = repo.createSession({ kind: "queue", name: "First" });
    const second = repo.createSession({ kind: "batch", name: "Second" });
    await repo.saveAssetMap(asset("shared"), drive);
    await repo.saveAssetMap(asset("private"), drive);
    repo.upsertEdit(edit(first.id, "shared"));
    repo.upsertEdit(edit(first.id, "private", 1));
    repo.upsertEdit(edit(second.id, "shared"));
    await repo.deleteSession(first.id, () => drive);
    expect(repo.getSession(first.id)).toBeUndefined();
    expect(repo.listEdits(first.id)).toEqual([]);
    expect(await repo.getAssetBlob("private", () => drive)).toBeUndefined();
    expect(await repo.getAssetBlob("shared", () => drive)).toBeDefined();
    await repo.deleteSession(second.id, () => drive);
    expect(await repo.getAssetBlob("shared", () => drive)).toBeUndefined();
    expect(drive.fileCount).toBe(0);
  });

  it("preserves pending cleanup across reopen and processes other files if the first delete fails", async () => {
    drive = new FakeDriveAdapter({ beforeDelete: (_id, attempt) => {
      if (attempt === 1) throw new PersistenceError("transient_network", "Retry later");
    } });
    const { id } = repo.createSession({ kind: "queue", name: "Two files" });
    for (const [order, assetId] of ["first", "second"].entries()) {
      await repo.saveAssetMap(asset(assetId), drive);
      repo.upsertEdit(edit(id, assetId, order));
    }
    const [firstId] = drive.listFileIds();
    await repo.deleteSession(id, () => drive);
    expect(repo.getSession(id)).toBeUndefined();
    expect(drive.listFileIds()).toEqual([firstId]);
    expect(db.prepare("SELECT * FROM cleanup_jobs WHERE status = 'pending'").all()).toEqual([
      expect.objectContaining({ drive_file_id: firstId, attempts: 1, last_error: "transient_network: Retry later" }),
    ]);
    await expect(repo.saveAssetMap(asset("first"), drive)).rejects.toMatchObject({ code: "conflict" });
    db.close();
    db = openDatabase(join(directory, "sessions.sqlite"));
    repo = new SqliteSessionRepository(db);
    await Promise.all([repo.drainCleanupJobs(() => drive), repo.drainCleanupJobs(() => drive)]);
    expect(drive.deleteCalls).toBe(3);
    expect(drive.fileCount).toBe(0);
    expect(db.prepare("SELECT status, attempts, last_error FROM cleanup_jobs WHERE drive_file_id = ?").get(firstId))
      .toMatchObject({ status: "completed", attempts: 2, last_error: null });
    expect(db.prepare("SELECT * FROM cleanup_jobs").all()).toHaveLength(2);
  });

  it("queues a removed edit or replaced Excel and accepts a confirmed missing file", async () => {
    const excel = { ...asset("old-excel"), kind: "excel" as const };
    await repo.saveAssetMap(excel, drive);
    const { id } = repo.createSession({ kind: "batch", name: "Batch", excelAssetId: excel.assetId });
    await repo.saveAssetMap(asset("isolated"), drive);
    repo.upsertEdit(edit(id, "isolated"));
    repo.deleteEdit(id, "isolated");
    repo.updateSession(id, { excelAssetId: null });
    expect(db.prepare("SELECT asset_id FROM cleanup_jobs WHERE status = 'pending' ORDER BY asset_id").all())
      .toEqual([{ asset_id: "isolated" }, { asset_id: "old-excel" }]);
    await drive.deleteOriginal(drive.listFileIds()[0]);
    await repo.drainCleanupJobs(() => drive);
    expect(drive.fileCount).toBe(0);
    expect(db.prepare("SELECT * FROM cleanup_jobs WHERE status = 'completed'").all()).toHaveLength(2);
    expect(repo.getSession(id)).toBeDefined();
  });

  it("checks all remaining references again before deleting a queued file", async () => {
    const { id } = repo.createSession({ kind: "queue", name: "Queue" });
    await repo.saveAssetMap(asset("also-in-library"), drive);
    repo.upsertEdit(edit(id, "also-in-library"));
    repo.deleteEdit(id, "also-in-library");
    const [driveFileId] = drive.listFileIds();
    const library = new PersistenceRepository(db);
    const photo = library.createOriginalPhoto({ mimeType: "image/jpeg", sizeBytes: 8, correlationKey: "library" });
    library.updateOriginalPhoto(photo.id, { driveFileId, uploadState: "completed" });
    const address = library.createSavedAddress({ streetLine: "1 A", wardName: "B", provinceName: "C" });
    library.createComposition({ photoId: photo.id, addressId: address.id, overlayTimestamp: "2026-01-01T08:00:00" });
    await repo.drainCleanupJobs(() => drive);
    expect(drive.deleteCalls).toBe(0);
    expect(db.prepare("SELECT status FROM cleanup_jobs").get()).toMatchObject({ status: "pending" });
  });

  it("upgrades the v2 schema from baeab20 without losing session records, assets or cleanup jobs", async () => {
    const { id } = repo.createSession({ kind: "batch", name: "v2 session" });
    await repo.saveAssetMap(asset("v2-image"), drive);
    db.exec(`DROP INDEX idx_asset_mappings_content; DROP INDEX idx_asset_mappings_drive;
      ALTER TABLE asset_mappings DROP COLUMN content_key; DELETE FROM schema_migrations WHERE version > 2;
      DROP TABLE session_backend_children; ALTER TABLE sessions DROP COLUMN pre_edit_updated_at;
      PRAGMA user_version = 2;
      INSERT INTO cleanup_jobs (drive_file_id, asset_id, correlation_key, status) VALUES ('old-drive', 'old', 'old-key', 'pending');`);
    db.close();
    db = openDatabase(join(directory, "sessions.sqlite"));
    repo = new SqliteSessionRepository(db);
    expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 4 });
    expect(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    expect(db.prepare("SELECT * FROM cleanup_jobs").all()).toMatchObject([{ drive_file_id: "old-drive", status: "pending" }]);
    expect(repo.getSession(id)?.name).toBe("v2 session");
    expect(await repo.getAssetBlob("v2-image", () => drive)).toMatchObject({ metadata: { assetId: "v2-image" } });
  });

  it("upgrades the v3 schema from 0a6aedd without rewriting existing session data or content keys", async () => {
    const original = asset("keyed-v3");
    const key = await sessionContentKey(original.blob, original.mimeType, original.kind);
    await repo.saveAssetMap(original, drive, key);
    const session = repo.createSession({ kind: "queue", name: "v3 session" });
    const existing = edit(session.id, original.assetId);
    repo.upsertEdit(existing);
    const previous = repo.getSession(session.id);
    db.exec(`DROP TABLE session_backend_children; ALTER TABLE sessions DROP COLUMN pre_edit_updated_at;
      DELETE FROM schema_migrations WHERE version = 4; PRAGMA user_version = 3;`);
    db.close();
    db = openDatabase(join(directory, "sessions.sqlite"));
    repo = new SqliteSessionRepository(db);
    expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 4 });
    expect(repo.getSession(session.id)).toEqual(previous);
    expect(repo.listEdits(session.id)).toEqual([existing]);
    expect(db.prepare("SELECT content_key FROM asset_mappings WHERE asset_id = ?").get(original.assetId)).toEqual({ content_key: key });
    expect(db.prepare("SELECT * FROM session_backend_children").all()).toEqual([]);
    repo.deleteEdit(session.id, original.assetId);
    expect(db.prepare("SELECT * FROM session_backend_children").all()).toMatchObject([{ kind: "edit", child_id: original.assetId }]);
  });

  it.each(["same ID", "new ID", "changed bytes"] as const)("reconciles a completed v2 mapping with %s after upgrade", async (scenario) => {
    const original = asset("legacy");
    await repo.saveAssetMap(original, drive);
    const [oldDriveId] = drive.listFileIds();
    db.exec(`DROP INDEX idx_asset_mappings_content; DROP INDEX idx_asset_mappings_drive;
      ALTER TABLE asset_mappings DROP COLUMN content_key; DELETE FROM schema_migrations WHERE version >= 3;
      DROP TABLE session_backend_children; ALTER TABLE sessions DROP COLUMN pre_edit_updated_at;
      PRAGMA user_version = 2;`);
    db.close();
    db = openDatabase(join(directory, "sessions.sqlite"));
    repo = new SqliteSessionRepository(db);
    const lookup = db.prepare("SELECT drive_file_id, content_key FROM asset_mappings WHERE asset_id = ?");
    expect(lookup.get("legacy")).toMatchObject({ drive_file_id: oldDriveId, content_key: null });
    const changed = asset("legacy", new Blob(["modified"], { type: original.mimeType })); // same size, different bytes
    const key = await sessionContentKey(original.blob, original.mimeType, original.kind);
    const changedKey = await sessionContentKey(changed.blob, changed.mimeType, changed.kind);
    if (scenario === "changed bytes") {
      await expect(repo.saveAssetMap(changed, drive, changedKey)).rejects.toMatchObject({ code: "conflict" });
      expect(lookup.get("legacy")).toMatchObject({ drive_file_id: oldDriveId, content_key: null });
      await repo.saveAssetMap({ ...changed, assetId: "new" }, drive, changedKey);
      expect(lookup.get("new")).toMatchObject({ content_key: changedKey });
      expect(lookup.get("new")?.drive_file_id).not.toBe(oldDriveId);
      expect(drive.fileCount).toBe(2);
    } else {
      const id = scenario === "same ID" ? "legacy" : "new";
      await repo.saveAssetMap({ ...original, assetId: id }, drive, key);
      expect(lookup.get(id)).toMatchObject({ drive_file_id: oldDriveId, content_key: key });
      expect(lookup.get("legacy")).toEqual(lookup.get(id));
      expect(drive.fileCount).toBe(1);
      expect(drive.uploadCalls).toBe(1);
    }
  });

  it("limits a new ID to four legacy Drive probes and falls back to upload if no candidate is verified", async () => {
    drive = new FakeDriveAdapter({ beforeDownload: (_id, attempt) => {
      if (attempt === 1) throw new PersistenceError("remote_file_missing", "Unavailable legacy candidate");
    } });
    // With equal timestamps, probe order is by asset ID. The matching file is fifth.
    for (let i = 0; i < 5; i++) {
      const data = i === 4 ? "original" : `changed${i}`;
      await repo.saveAssetMap(asset(`legacy-${i}`, new Blob([data], { type: "image/jpeg" })), drive);
    }
    db.prepare("UPDATE asset_mappings SET updated_at = 'same'").run();
    const current = asset("upload-now");
    await repo.saveAssetMap(current, drive, await sessionContentKey(current.blob, current.mimeType, current.kind));
    expect(drive.downloadCalls).toBe(4);
    expect(drive.fileCount).toBe(6);
  });

  it("reports typed Drive failure and retries the same asset", async () => {
    drive = new FakeDriveAdapter({ beforeUpload: (_input, attempt) => {
      if (attempt === 1) throw new PersistenceError("drive_storage_full", "Full");
    } });
    await expect(repo.saveAssetMap(asset("retry"), drive)).rejects.toMatchObject({ code: "drive_storage_full" });
    await repo.saveAssetMap(asset("retry"), drive);
    expect(drive.fileCount).toBe(1);
  });

  it("reconciles a stored Drive file if its upload response was lost", async () => {
    const upload = drive.uploadOriginal.bind(drive);
    drive.uploadOriginal = async (input) => {
      await upload(input);
      throw new PersistenceError("transient_network", "Lost response");
    };
    await expect(repo.saveAssetMap(asset("lost-response"), drive)).rejects.toMatchObject({ code: "transient_network" });
    await repo.saveAssetMap(asset("lost-response"), drive);
    expect(drive.uploadCalls).toBe(1);
    expect((await repo.getAssetBlob("lost-response", () => drive))?.bytes.byteLength).toBe(8);
  });
});
