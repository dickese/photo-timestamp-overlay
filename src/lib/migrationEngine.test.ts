import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { FakeDriveAdapter } from "./driveAdapter";
import {
  finalizeMigrationCutover,
  LEGACY_MIGRATION_STATE_KEY,
  migrateSnapshotToSqliteAndDrive,
  migrationSnapshotHash,
  verifyMigration,
} from "./migrationEngine";
import { PersistenceError } from "./persistenceErrors";
import {
  deleteVerifiedLegacyDatabase,
  hasLegacySessionDatabase,
  readIndexedDbSnapshot,
  SESSION_DB_NAME,
  type IndexedDbMigrationSnapshot,
} from "./legacySessionSnapshot";
import { openDatabase } from "./sqliteDb";
import { SqliteSessionRepository } from "./sqliteSessionRepository";

async function seedLegacyIndexedDb() {
  const timestamp = "2026-12-20T00:00:00.000Z";
  const session = {
    id: "legacy-session",
    kind: "batch",
    name: "Batch Migration Test",
    settings: { stepMinutes: 5 },
    excelInfo: { rows: 1 },
    excelAssetId: "asset-excel-1",
    imageCount: 2,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const idb = new IDBFactory();
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(SESSION_DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("sessions", { keyPath: "id" });
      request.result.createObjectStore("assets", { keyPath: "assetId" });
      request.result.createObjectStore("edits", { keyPath: ["sessionId", "assetId"] });
      request.result.createObjectStore("folders", { keyPath: ["sessionId", "folderNumber"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction(["sessions", "assets", "edits", "folders"], "readwrite");
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  tx.objectStore("sessions").put(session);

  const img1 = new Blob(["image-bytes-one"], { type: "image/jpeg" });
  const img2 = new Blob(["image-bytes-two"], { type: "image/png" });
  const xls = new Blob(["excel-bytes"], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

  tx.objectStore("assets").put({
    assetId: "asset-img-1",
    blob: img1,
    mimeType: "image/jpeg",
    fileName: "one.jpg",
    size: img1.size,
    width: 960,
    height: 1280,
    kind: "image",
    createdAt: "2026-12-20T00:00:00.000Z",
  });
  tx.objectStore("assets").put({
    assetId: "asset-img-2",
    blob: img2,
    mimeType: "image/png",
    fileName: "two.png",
    size: img2.size,
    width: 960,
    height: 1280,
    kind: "image",
    createdAt: "2026-12-20T00:01:00.000Z",
  });
  tx.objectStore("assets").put({
    assetId: "asset-excel-1",
    blob: xls,
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: "addresses.xlsx",
    size: xls.size,
    width: 0,
    height: 0,
    kind: "excel",
    createdAt: "2026-12-20T00:02:00.000Z",
  });

  tx.objectStore("folders").put({
    sessionId: session.id,
    folderNumber: 1,
    label: "1",
    addressLines: ["10 Đường A", "Phường B", "Hà Nội"],
    missingAddress: false,
  });

  tx.objectStore("edits").put({
    sessionId: session.id,
    assetId: "asset-img-1",
    order: 0,
    folderNumber: 1,
    timestampValue: "2026-12-20T08:00:00",
    addressLines: ["10 Đường A", "Phường B", "Hà Nội"],
  });
  tx.objectStore("edits").put({
    sessionId: session.id,
    assetId: "asset-img-2",
    order: 1,
    folderNumber: 1,
    timestampValue: "2026-12-20T08:05:00",
    addressLines: ["10 Đường A", "Phường B", "Hà Nội"],
  });

  await done;
  db.close();
  return idb;
}

describe("migrationEngine (IndexedDB -> SQLite + Drive)", () => {
  it.each(["session PATCH", "session DELETE", "folder PUT", "edit DELETE"] as const)("rejects finalize and retains IndexedDB after a post-verification %s", async (mutation) => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    try {
      await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
      const verification = await verifyMigration(snapshot, db, drive);
      expect(verification.cutoverReady).toBe(true);
      const repo = new SqliteSessionRepository(db);
      if (mutation === "session PATCH") repo.updateSession(snapshot.sessions[0].id, { name: "Changed backend data" });
      else if (mutation === "session DELETE") await repo.deleteSession(snapshot.sessions[0].id, () => drive);
      else if (mutation === "folder PUT") repo.upsertFolder({ ...snapshot.folders[0], label: "Changed backend folder" });
      else repo.deleteEdit(snapshot.edits[0].sessionId, snapshot.edits[0].assetId);
      await expect(deleteVerifiedLegacyDatabase(snapshot, () => {}, idb, {
        beforeDelete: async () => { finalizeMigrationCutover(migrationSnapshotHash(snapshot), verification.targetRevision!, db); },
      })).rejects.toMatchObject({ code: "conflict" });
      expect(await readIndexedDbSnapshot(idb)).toEqual(snapshot);
    } finally { db.close(); }
  });

  it("recovers an unowned v1 partial import made by 504cbdb without overwriting unrelated sessions", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const directory = mkdtempSync(join(tmpdir(), "photo-legacy-v1-"));
    const path = join(directory, "migration.sqlite");
    let db = openDatabase(path);
    const drive = new FakeDriveAdapter();
    try {
      // 504cbdb imported metadata in one v1 transaction, without app_settings
      // ownership, then uploaded the pending assets separately.
      db.exec(`DROP INDEX idx_asset_mappings_content; DROP INDEX idx_asset_mappings_drive;
        ALTER TABLE asset_mappings DROP COLUMN content_key; DROP TABLE cleanup_jobs;
        DROP TABLE session_backend_children; ALTER TABLE sessions DROP COLUMN pre_edit_updated_at;
        DELETE FROM schema_migrations WHERE version > 1; PRAGMA user_version = 1;`);
      const [session] = snapshot.sessions;
      db.prepare(`INSERT INTO sessions VALUES (?, 'Old name', ?, ?, ?, ?, NULL, NULL, ?)`).run(
        session.id, session.kind, session.createdAt, session.updatedAt, session.imageCount, session.excelAssetId!);
      const unrelated = new SqliteSessionRepository(db).createSession({ kind: "batch", name: "Native session" });
      for (const folder of snapshot.folders) db.prepare("INSERT INTO folders VALUES (?, ?, 'Old label', ?, 1)")
        .run(folder.sessionId, folder.folderNumber, JSON.stringify(folder.addressLines));
      for (const edit of snapshot.edits) db.prepare("INSERT INTO edits VALUES (?, ?, 9, ?, 'old timestamp', ?)")
        .run(edit.sessionId, edit.assetId, edit.folderNumber, JSON.stringify(edit.addressLines));
      for (const asset of snapshot.assets) {
        const key = `idb-asset:${asset.assetId}`;
        if (asset.kind === "image") db.prepare(`INSERT INTO original_photos (id, mime_type, size_bytes, width, height,
          upload_state, correlation_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`)
          .run(asset.assetId, asset.mimeType, asset.size, asset.width, asset.height, key, asset.createdAt, asset.createdAt);
        db.prepare(`INSERT INTO asset_mappings (asset_id, photo_id, kind, file_name, mime_type, size_bytes, width, height,
          upload_state, correlation_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`)
          .run(asset.assetId, asset.kind === "image" ? asset.assetId : null, asset.kind, asset.fileName, asset.mimeType,
            asset.size, asset.width, asset.height, key, asset.createdAt, asset.createdAt);
      }
      expect(db.prepare("SELECT * FROM app_settings").all()).toEqual([]);
      db.close();
      db = openDatabase(path);
      expect((await migrateSnapshotToSqliteAndDrive(snapshot, db, drive)).assetsFailed).toEqual([]);
      const verification = await verifyMigration(snapshot, db, drive);
      expect(verification.cutoverReady).toBe(true);
      const repo = new SqliteSessionRepository(db);
      expect(repo.getSession(unrelated.id)).toEqual(unrelated);
      expect(repo.listEdits(session.id)).toEqual(snapshot.edits);
      expect(repo.listFolders(session.id)).toEqual(snapshot.folders);
      await deleteVerifiedLegacyDatabase(snapshot, () => {}, idb, {
        beforeDelete: async () => { finalizeMigrationCutover(migrationSnapshotHash(snapshot), verification.targetRevision!, db); },
      });
      expect(await hasLegacySessionDatabase(idb)).toBe(false);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not claim an unmarked session with a newer backend edit", async () => {
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    try {
      const snapshot = { sessions: [{ id: "old-id", name: "Legacy", kind: "queue" as const, imageCount: 0,
        createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }], assets: [], folders: [], edits: [] };
      db.prepare(`INSERT INTO sessions (id, name, kind, created_at, updated_at, image_count)
        VALUES (?, 'Active backend', 'queue', ?, '2026-01-02T00:00:00Z', 0)`).run(snapshot.sessions[0].id, snapshot.sessions[0].createdAt);
      await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
      expect((await verifyMigration(snapshot, db, drive)).cutoverReady).toBe(false);
      expect(new SqliteSessionRepository(db).getSession("old-id")?.name).toBe("Active backend");
    } finally { db.close(); }
  });

  it("does not treat a corrupt marker as an unmarked v1 attempt", async () => {
    const db = openDatabase(":memory:");
    const snapshot = await readIndexedDbSnapshot(await seedLegacyIndexedDb());
    try {
      db.prepare("INSERT INTO app_settings VALUES (?, 'not JSON', ?)").run(LEGACY_MIGRATION_STATE_KEY, snapshot.sessions[0].updatedAt);
      await expect(migrateSnapshotToSqliteAndDrive(snapshot, db, new FakeDriveAdapter())).rejects.toMatchObject({ code: "conflict" });
      expect(new SqliteSessionRepository(db).listSessions()).toEqual([]);
    } finally { db.close(); }
  });

  it("migrates seeded IndexedDB data, verifies counts/FKs/metadata/bytes, and is idempotent on re-run", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    const sessions = new SqliteSessionRepository(db);
    sessions.createSession({ kind: "queue", name: "Existing backend data" });

    const firstRun = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(firstRun.assetsFailed).toHaveLength(0);
    expect(firstRun.assetsUploaded).toBe(3);
    expect(drive.fileCount).toBe(3);

    const verified1 = await verifyMigration(snapshot, db, drive);
    expect(verified1.ok).toBe(true);
    expect(verified1.cutoverReady).toBe(true);
    expect(verified1.foreignKeyViolations).toBe(0);
    expect(verified1.orphanAssetMaps).toBe(0);
    expect(verified1.metadataMismatches).toBe(0);
    expect(verified1.readableDriveFiles).toBe(3);
    expect(verified1.counts.sqlite.photos).toBe(2);

    // Re-running migration must not duplicate Drive files or SQLite records.
    const secondRun = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(secondRun.assetsUploaded).toBe(0);
    expect(secondRun.assetsSkippedAlreadyUploaded).toBe(3);
    expect(drive.fileCount).toBe(3);

    const verified2 = await verifyMigration(snapshot, db, drive);
    expect(verified2.ok).toBe(true);
    expect(verified2.orphanAssetMaps).toBe(0);
    expect(sessions.listSessions()).toHaveLength(2);
    expect(await hasLegacySessionDatabase(idb)).toBe(true);
    await deleteVerifiedLegacyDatabase(snapshot, () => { throw new Error("Unexpected cutover block"); }, idb);
    expect(await hasLegacySessionDatabase(idb)).toBe(false);
    expect(await idb.databases()).toEqual([]);

    db.close();
  });

  it("resumes cleanly after partial upload failure without duplicating already uploaded files", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");

    let shouldFailMiddleAsset = true;
    const drive = new FakeDriveAdapter({
      beforeUpload: (input) => {
        if (shouldFailMiddleAsset && input.fileName === "two.png") {
          shouldFailMiddleAsset = false;
          throw new PersistenceError(
            "rate_limited",
            "Drive tạm thời giới hạn tần suất.",
          );
        }
      },
    });

    const partialRun = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(partialRun.assetsFailed).toHaveLength(1);
    expect(partialRun.assetsFailed[0].assetId).toBe("asset-img-2");
    expect(partialRun.assetsFailed[0].code).toBe("rate_limited");
    expect(drive.fileCount).toBe(2);

    const verifyDuringFailure = await verifyMigration(snapshot, db, drive);
    expect(verifyDuringFailure.ok).toBe(false);
    expect(verifyDuringFailure.cutoverReady).toBe(false);
    expect(await readIndexedDbSnapshot(idb)).toMatchObject({ sessions: snapshot.sessions, edits: snapshot.edits });

    // Retry resumes only the failed asset; total Drive files remains 3.
    const resumeRun = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(resumeRun.assetsFailed).toHaveLength(0);
    expect(resumeRun.assetsUploaded).toBe(1);
    expect(resumeRun.assetsSkippedAlreadyUploaded).toBe(2);
    expect(drive.fileCount).toBe(3);

    const verifiedAfterResume = await verifyMigration(snapshot, db, drive);
    expect(verifiedAfterResume.ok).toBe(true);
    expect(verifiedAfterResume.orphanAssetMaps).toBe(0);
    expect(verifiedAfterResume.readableDriveFiles).toBe(3);

    db.close();
  });

  it("retains the source if a legacy writer changed metadata after verification", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    snapshot.sessions[0].name = "stale copy";
    await expect(deleteVerifiedLegacyDatabase(snapshot, () => {}, idb)).rejects.toThrow(/vừa thay đổi/);
    expect((await readIndexedDbSnapshot(idb)).sessions[0].name).toBe("Batch Migration Test");
  });

  it("synchronises migration-owned rows when the authoritative legacy snapshot changes before cutover", async () => {
    const idb = await seedLegacyIndexedDb();
    const initial = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");

    let failMiddleAsset = true;
    const drive = new FakeDriveAdapter({
      beforeUpload: (input) => {
        if (failMiddleAsset && input.fileName === "two.png") {
          failMiddleAsset = false;
          throw new PersistenceError("rate_limited", "Drive tạm thời giới hạn tần suất.");
        }
      },
    });
    const sessions = new SqliteSessionRepository(db);
    const existing = sessions.createSession({ kind: "queue", name: "Existing backend data" });

    const partialRun = await migrateSnapshotToSqliteAndDrive(initial, db, drive);
    expect(partialRun.assetsFailed).toHaveLength(1);
    expect(drive.fileCount).toBe(2);

    // The old app is still authoritative before cutover and edits its IndexedDB data.
    const legacyDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = idb.open(SESSION_DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const legacyTx = legacyDb.transaction(["sessions", "edits", "folders"], "readwrite");
    const legacyDone = new Promise<void>((resolve, reject) => {
      legacyTx.oncomplete = () => resolve();
      legacyTx.onabort = () => reject(legacyTx.error);
    });
    const legacySession = initial.sessions[0];
    legacyTx.objectStore("sessions").put({
      ...legacySession,
      name: "Batch Migration Test (edited)",
      updatedAt: "2026-12-21T10:00:00.000Z",
      imageCount: 3,
    });
    const legacyEdit = initial.edits.find((edit) => edit.assetId === "asset-img-1")!;
    legacyTx.objectStore("edits").put({
      ...legacyEdit,
      timestampValue: "2026-12-21T09:30:00",
      order: 5,
      addressLines: ["11 Đường B", "Phường C", "Hà Nội"],
    });
    legacyTx.objectStore("folders").put({
      ...initial.folders[0],
      label: "1A",
      addressLines: ["11 Đường B", "Phường C", "Hà Nội"],
      missingAddress: true,
    });
    await legacyDone;
    legacyDb.close();
    const changed: IndexedDbMigrationSnapshot = await readIndexedDbSnapshot(idb);

    // Before retry, verification against the changed snapshot cannot cut over.
    const staleVerification = await verifyMigration(changed, db, drive);
    expect(staleVerification.ok).toBe(false);
    expect(staleVerification.cutoverReady).toBe(false);

    const retryRun = await migrateSnapshotToSqliteAndDrive(changed, db, drive);
    expect(retryRun.assetsFailed).toHaveLength(0);
    expect(retryRun.assetsUploaded).toBe(1);
    expect(retryRun.assetsSkippedAlreadyUploaded).toBe(2);
    expect(drive.fileCount).toBe(3);

    expect(sessions.getSession("legacy-session")).toMatchObject({
      name: "Batch Migration Test (edited)",
      updatedAt: "2026-12-21T10:00:00.000Z",
      imageCount: 3,
    });
    expect(sessions.listEdits("legacy-session").find((edit) => edit.assetId === "asset-img-1")).toMatchObject({
      timestampValue: "2026-12-21T09:30:00",
      order: 5,
      addressLines: ["11 Đường B", "Phường C", "Hà Nội"],
    });
    expect(sessions.listFolders("legacy-session")).toEqual([
      {
        sessionId: "legacy-session",
        folderNumber: 1,
        label: "1A",
        addressLines: ["11 Đường B", "Phường C", "Hà Nội"],
        missingAddress: true,
      },
    ]);

    // Unrelated backend rows are preserved.
    expect(sessions.getSession(existing.id)?.name).toBe("Existing backend data");
    expect(sessions.listSessions()).toHaveLength(2);

    const verified = await verifyMigration(changed, db, drive);
    expect(verified.ok).toBe(true);
    expect(verified.cutoverReady).toBe(true);
    expect(verified.metadataMismatches).toBe(0);
    expect(verified.readableDriveFiles).toBe(3);

    // IndexedDB stays intact (with the authoritative changed data) until verified and cut over.
    expect(await hasLegacySessionDatabase(idb)).toBe(true);
    expect((await readIndexedDbSnapshot(idb)).sessions[0].name).toBe("Batch Migration Test (edited)");
    await deleteVerifiedLegacyDatabase(changed, () => {
      throw new Error("Unexpected cutover block");
    }, idb);
    expect(await hasLegacySessionDatabase(idb)).toBe(false);
    db.close();
  });

  it("allows a changed legacy retry after server verification when cutover was not finalized", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshotA = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    const sessions = new SqliteSessionRepository(db);

    const firstRun = await migrateSnapshotToSqliteAndDrive(snapshotA, db, drive);
    expect(firstRun.assetsFailed).toHaveLength(0);
    const verifiedA = await verifyMigration(snapshotA, db, drive);
    expect(verifiedA.ok).toBe(true);
    expect(verifiedA.cutoverReady).toBe(true);

    const marker = db
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get(LEGACY_MIGRATION_STATE_KEY) as { value: string } | undefined;
    expect(marker).toBeDefined();
    const markerState = JSON.parse(marker!.value) as { status: string; owned: { sessions: string[]; assets: string[] } };
    expect(markerState.status).toBe("verified");
    expect(markerState.owned.sessions).toContain("legacy-session");
    expect(markerState.owned.assets).toContain("asset-img-1");

    // Server already returned verify ok, but the legacy app changes IndexedDB before
    // cutover, so the browser's locked read-side recheck rejects and keeps IndexedDB.
    const legacyDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = idb.open(SESSION_DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const legacyTx = legacyDb.transaction("sessions", "readwrite");
    const legacyDone = new Promise<void>((resolve, reject) => {
      legacyTx.oncomplete = () => resolve();
      legacyTx.onabort = () => reject(legacyTx.error);
    });
    legacyTx.objectStore("sessions").put({
      ...snapshotA.sessions[0],
      name: "Changed before cutover",
      updatedAt: "2026-12-22T00:00:00.000Z",
    });
    await legacyDone;
    legacyDb.close();
    await expect(deleteVerifiedLegacyDatabase(snapshotA, () => {}, idb)).rejects.toThrow(/vừa thay đổi/);
    expect(await hasLegacySessionDatabase(idb)).toBe(true);
    expect((await readIndexedDbSnapshot(idb)).sessions[0].name).toBe("Changed before cutover");

    // A changed re-submit must still be allowed until actual finalization/cutover ack.
    const snapshotB = await readIndexedDbSnapshot(idb);
    const retry = await migrateSnapshotToSqliteAndDrive(snapshotB, db, drive);
    expect(retry.assetsFailed).toHaveLength(0);
    expect(retry.assetsUploaded).toBe(0);
    expect(retry.assetsSkippedAlreadyUploaded).toBe(3);
    expect(drive.fileCount).toBe(3);
    expect(sessions.getSession("legacy-session")?.name).toBe("Changed before cutover");

    const verifiedB = await verifyMigration(snapshotB, db, drive);
    expect(verifiedB.ok).toBe(true);
    expect(verifiedB.cutoverReady).toBe(true);

    // Cutover ack/finalization happens after the locked read-side recheck and before deletion.
    const order: string[] = [];
    await deleteVerifiedLegacyDatabase(snapshotB, () => {}, idb, {
      beforeDelete: async () => {
        order.push("finalize");
        const state = finalizeMigrationCutover(migrationSnapshotHash(snapshotB), verifiedB.targetRevision!, db);
        expect(state.status).toBe("finalized");
      },
    });
    expect(order).toEqual(["finalize"]);
    expect(await hasLegacySessionDatabase(idb)).toBe(false);
    expect(await idb.databases()).toEqual([]);
    db.close();
  });

  it("guards finalized/cut-over data from stale snapshots and active backend edits", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    const sessions = new SqliteSessionRepository(db);

    const firstRun = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(firstRun.assetsFailed).toHaveLength(0);
    const verified = await verifyMigration(snapshot, db, drive);
    expect(verified.ok).toBe(true);
    expect(verified.cutoverReady).toBe(true);

    const snapshotHash = migrationSnapshotHash(snapshot);
    // Finalization requires a verified matching snapshot (wrong hash/unverified rejected).
    expect(() => finalizeMigrationCutover("0".repeat(64), verified.targetRevision!, db)).toThrow(/xác minh/);
    expect(() => finalizeMigrationCutover(snapshotHash, "0".repeat(64), db)).toThrow(/xác minh/);
    const finalized = finalizeMigrationCutover(snapshotHash, verified.targetRevision!, db);
    expect(finalized.status).toBe("finalized");
    expect(finalizeMigrationCutover(snapshotHash, verified.targetRevision!, db).status).toBe("finalized");

    // Simulate active backend edits after finalization/cutover.
    sessions.updateSession("legacy-session", { name: "Active backend edit", imageCount: 7 });

    const changed: IndexedDbMigrationSnapshot = {
      ...snapshot,
      sessions: snapshot.sessions.map((session) => ({
        ...session,
        name: "Stale legacy change",
        updatedAt: "2026-12-22T00:00:00.000Z",
      })),
    };

    // A changed legacy snapshot after finalization is rejected without touching backend rows.
    await expect(migrateSnapshotToSqliteAndDrive(changed, db, drive)).rejects.toMatchObject({ code: "conflict" });
    expect(sessions.getSession("legacy-session")).toMatchObject({ name: "Active backend edit", imageCount: 7 });

    // Even an identical snapshot retry is idempotent for uploads and never overwrites edits.
    const identicalRetry = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(identicalRetry.assetsUploaded).toBe(0);
    expect(identicalRetry.assetsSkippedAlreadyUploaded).toBe(3);
    expect(drive.fileCount).toBe(3);
    expect(sessions.getSession("legacy-session")).toMatchObject({ name: "Active backend edit", imageCount: 7 });

    const postCutoverVerify = await verifyMigration(snapshot, db, drive);
    expect(postCutoverVerify.ok).toBe(false);
    expect(postCutoverVerify.cutoverReady).toBe(false);
    const changedVerify = await verifyMigration(changed, db, drive);
    expect(changedVerify.ok).toBe(false);
    expect(changedVerify.cutoverReady).toBe(false);
    db.close();
  });

  it("retains the verified source when cutover finalization fails before deletion", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect((await verifyMigration(snapshot, db, drive)).cutoverReady).toBe(true);

    await expect(deleteVerifiedLegacyDatabase(snapshot, () => {}, idb, {
      beforeDelete: async () => {
        throw new PersistenceError("transient_network", "ack failed");
      },
    })).rejects.toThrow(/ack failed/);
    expect(await hasLegacySessionDatabase(idb)).toBe(true);
    expect((await readIndexedDbSnapshot(idb)).sessions[0].name).toBe("Batch Migration Test");

    await deleteVerifiedLegacyDatabase(snapshot, () => {}, idb);
    expect(await hasLegacySessionDatabase(idb)).toBe(false);
    expect(await idb.databases()).toEqual([]);
    db.close();
  });

  it("recovers after a lost finalize acknowledgement when the backend is unchanged", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    const sessions = new SqliteSessionRepository(db);
    await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    const initialVerification = await verifyMigration(snapshot, db, drive);
    expect(initialVerification.cutoverReady).toBe(true);
    const snapshotHash = migrationSnapshotHash(snapshot);

    // The browser sends the cutover ack; the server persists finalization but the
    // response is lost, so the browser keeps IndexedDB instead of deleting it.
    await expect(deleteVerifiedLegacyDatabase(snapshot, () => {}, idb, {
      beforeDelete: async () => {
        expect(finalizeMigrationCutover(snapshotHash, initialVerification.targetRevision!, db).status).toBe("finalized");
        throw new PersistenceError("transient_network", "finalize response lost");
      },
    })).rejects.toThrow(/finalize response lost/);
    expect(await hasLegacySessionDatabase(idb)).toBe(true);
    expect(sessions.getSession("legacy-session")?.name).toBe("Batch Migration Test");

    // Re-submitting the unchanged snapshot after a lost ack is read-only and succeeds.
    const retry = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(retry.assetsFailed).toHaveLength(0);
    expect(retry.assetsUploaded).toBe(0);
    expect(retry.assetsSkippedAlreadyUploaded).toBe(3);
    expect(drive.fileCount).toBe(3);
    expect(sessions.getSession("legacy-session")?.name).toBe("Batch Migration Test");

    const verified = await verifyMigration(snapshot, db, drive);
    expect(verified.ok).toBe(true);
    expect(verified.cutoverReady).toBe(true);
    const marker = JSON.parse(
      (db.prepare("SELECT value FROM app_settings WHERE key = ?").get(LEGACY_MIGRATION_STATE_KEY) as { value: string }).value,
    ) as { status: string };
    expect(marker.status).toBe("finalized");

    // Re-sending the ack is idempotent and completes local deletion.
    await deleteVerifiedLegacyDatabase(snapshot, () => {}, idb, {
      beforeDelete: async () => {
        expect(finalizeMigrationCutover(snapshotHash, verified.targetRevision!, db).status).toBe("finalized");
      },
    });
    expect(await hasLegacySessionDatabase(idb)).toBe(false);
    expect(await idb.databases()).toEqual([]);
    db.close();
  });

  it("does not insert or overwrite unrelated backend rows that collide with legacy ids", async () => {
    const idb = await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot(idb);
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();
    const sessions = new SqliteSessionRepository(db);
    const timestamp = "2026-12-19T00:00:00.000Z";
    db.prepare(
      `INSERT INTO sessions (
        id, name, kind, created_at, updated_at, image_count,
        settings_json, excel_info_json, excel_asset_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run("legacy-session", "Active backend session", "queue", timestamp, timestamp, 9, null, null, null);

    const run = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    expect(run.assetsFailed).toHaveLength(0);
    expect(sessions.getSession("legacy-session")).toMatchObject({
      name: "Active backend session",
      imageCount: 9,
    });
    expect(sessions.listFolders("legacy-session")).toHaveLength(0);
    expect(sessions.listEdits("legacy-session")).toHaveLength(0);

    const verified = await verifyMigration(snapshot, db, drive);
    expect(verified.ok).toBe(false);
    expect(verified.cutoverReady).toBe(false);
    expect(sessions.getSession("legacy-session")).toMatchObject({
      name: "Active backend session",
      imageCount: 9,
    });
    db.close();
  });
});
