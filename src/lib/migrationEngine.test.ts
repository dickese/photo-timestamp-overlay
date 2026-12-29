import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { FakeDriveAdapter } from "./driveAdapter";
import {
  migrateSnapshotToSqliteAndDrive,
  readIndexedDbSnapshot,
  verifyMigration,
} from "./migrationEngine";
import { PersistenceError } from "./persistenceErrors";
import {
  createSession,
  deleteSession,
  saveAsset,
  upsertEdit,
  upsertFolder,
} from "./sessionRepository";
import { openDatabase } from "./sqliteDb";

const createdSessions: string[] = [];

afterEach(async () => {
  for (const id of createdSessions.splice(0)) {
    await deleteSession(id).catch(() => undefined);
  }
});

async function seedLegacyIndexedDb() {
  const session = await createSession({
    kind: "batch",
    name: "Batch Migration Test",
    settings: { stepMinutes: 5 },
    excelInfo: { rows: 1 },
    excelAssetId: "asset-excel-1",
  });
  createdSessions.push(session.id);

  const img1 = new Blob(["image-bytes-one"], { type: "image/jpeg" });
  const img2 = new Blob(["image-bytes-two"], { type: "image/png" });
  const xls = new Blob(["excel-bytes"], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

  await saveAsset({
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
  await saveAsset({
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
  await saveAsset({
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

  await upsertFolder({
    sessionId: session.id,
    folderNumber: 1,
    label: "1",
    addressLines: ["10 Đường A", "Phường B", "Hà Nội"],
    missingAddress: false,
  });

  await upsertEdit({
    sessionId: session.id,
    assetId: "asset-img-1",
    order: 0,
    folderNumber: 1,
    timestampValue: "2026-12-20T08:00:00",
    addressLines: ["10 Đường A", "Phường B", "Hà Nội"],
  });
  await upsertEdit({
    sessionId: session.id,
    assetId: "asset-img-2",
    order: 1,
    folderNumber: 1,
    timestampValue: "2026-12-20T08:05:00",
    addressLines: ["10 Đường A", "Phường B", "Hà Nội"],
  });

  return session;
}

describe("migrationEngine (IndexedDB -> SQLite + Drive)", () => {
  it("migrates seeded IndexedDB data, verifies counts/FKs/metadata/bytes, and is idempotent on re-run", async () => {
    await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot();
    const db = openDatabase(":memory:");
    const drive = new FakeDriveAdapter();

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

    db.close();
  });

  it("resumes cleanly after partial upload failure without duplicating already uploaded files", async () => {
    await seedLegacyIndexedDb();
    const snapshot = await readIndexedDbSnapshot();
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
});
