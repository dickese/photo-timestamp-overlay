import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeDriveAdapter } from "./driveAdapter";
import { PersistenceError } from "./persistenceErrors";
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
