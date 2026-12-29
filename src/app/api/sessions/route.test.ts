import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_ENV } from "../../../lib/apiAuth";
import { sessionContentKey } from "../../../lib/contentFingerprint";
import type { FakeDriveAdapter } from "../../../lib/driveAdapter";
import { getDriveAdapter } from "../../../lib/persistenceRepository";
import { closeDefaultDb, DB_PATH_ENV, getDefaultDb } from "../../../lib/sqliteDb";
import { SqliteSessionRepository } from "../../../lib/sqliteSessionRepository";
import type { AssetKind, SessionKind } from "../../../types/session";
import { finalizeMigrationCutover, migrateSnapshotToSqliteAndDrive, migrationSnapshotHash, verifyMigration } from "../../../lib/migrationEngine";
import type { IndexedDbMigrationSnapshot } from "../../../lib/legacySessionSnapshot";
import { DELETE, PATCH, PUT } from "./[id]/[[...resource]]/route";
import { PUT as putAsset } from "./assets/[id]/content/route";
import { POST } from "./route";

// Resolve the Next.js aliases to the real modules in Vitest's default configuration.
vi.mock("@/lib/apiResponse", () => import("../../../lib/apiResponse"));
vi.mock("@/lib/apiRouteAuth", () => import("../../../lib/apiRouteAuth"));
vi.mock("@/lib/contentFingerprint", () => import("../../../lib/contentFingerprint"));
vi.mock("@/lib/persistenceErrors", () => import("../../../lib/persistenceErrors"));
vi.mock("@/lib/persistenceRepository", () => import("../../../lib/persistenceRepository"));
vi.mock("@/lib/sessionValidation", () => import("../../../lib/sessionValidation"));
vi.mock("@/lib/sqliteDb", () => import("../../../lib/sqliteDb"));
vi.mock("@/lib/sqliteSessionRepository", () => import("../../../lib/sqliteSessionRepository"));

const accessToken = "route-test-token";
const timestamp = "2026-01-01T00:00:00.000Z";
const addressLines = ["A", "B", "C"];

function request(method: string, path: string, body: object): Request {
  return new Request(`http://localhost/api/sessions${path}`, {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
  });
}

function patchSession(id: string, patch: object) {
  return PATCH(request("PATCH", `/${id}`, patch), { params: Promise.resolve({ id }) });
}

function putEdit(sessionId: string, assetId: string, folderNumber: number | null = null, order = 0) {
  return PUT(request("PUT", `/${sessionId}/edits`, {
    sessionId, assetId, folderNumber, order, timestampValue: "", addressLines,
  }), { params: Promise.resolve({ id: sessionId, resource: ["edits"] }) });
}

function insertAsset(id: string, kind: AssetKind, state = "completed", driveFileId: string | null = `drive-${id}`) {
  getDefaultDb().prepare(`INSERT INTO asset_mappings (asset_id, kind, file_name, mime_type, size_bytes,
    width, height, drive_file_id, upload_state, correlation_key, created_at, updated_at)
    VALUES (?, ?, ?, 'application/octet-stream', 1, 0, 0, ?, ?, ?, ?, ?)`)
    .run(id, kind, id, driveFileId, state, `session-asset:${id}`, timestamp, timestamp);
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

describe("session route writes", () => {
  let repo: SqliteSessionRepository;

  beforeEach(() => {
    vi.stubEnv(DB_PATH_ENV, ":memory:");
    vi.stubEnv(ACCESS_TOKEN_ENV, accessToken);
    repo = new SqliteSessionRepository(getDefaultDb());
  });

  afterEach(() => {
    closeDefaultDb();
    vi.unstubAllEnvs();
  });

  it.each(["folder PUT", "edit DELETE", "source removal", "edit PUT with source removal"] as const)("reconciles an unowned v1 partial import after %s", async (scenario) => {
    vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "fake");
    const drive = getDriveAdapter();
    const db = getDefaultDb();
    const id = "v1-" + scenario;
    const assetId = id + "-image";
    const folder = { sessionId: id, folderNumber: 1, label: "legacy folder", addressLines: ["A", "B", "C"] as [string, string, string], missingAddress: false };
    const image = new Blob(["legacy"], { type: "image/png" });
    const snapshot: IndexedDbMigrationSnapshot = {
      sessions: [{ id, name: "Legacy", kind: "batch", createdAt: timestamp, updatedAt: timestamp, imageCount: 1 }],
      folders: [folder],
      edits: [{ sessionId: id, assetId, order: 0, folderNumber: 1, timestampValue: "", addressLines: folder.addressLines }],
      assets: [{ assetId, blob: image, kind: "image", mimeType: image.type, size: image.size, fileName: "old.png", width: 1, height: 1, createdAt: timestamp }],
    };
    // v1 wrote metadata and pending mappings but had no ownership marker.
    db.prepare("INSERT INTO sessions (id, name, kind, created_at, updated_at, image_count) VALUES (?, 'Legacy', 'batch', ?, ?, 1)").run(id, timestamp, timestamp);
    db.prepare("INSERT INTO folders VALUES (?, 1, 'legacy folder', ?, 0)").run(id, JSON.stringify(folder.addressLines));
    db.prepare("INSERT INTO edits VALUES (?, ?, 0, 1, '', ?)").run(id, assetId, JSON.stringify(folder.addressLines));
    db.prepare(`INSERT INTO original_photos (id, mime_type, size_bytes, width, height, upload_state, correlation_key, created_at, updated_at)
      VALUES (?, 'image/png', ?, 1, 1, 'pending', ?, ?, ?)`).run(assetId, image.size, `idb-asset:${assetId}`, timestamp, timestamp);
    db.prepare(`INSERT INTO asset_mappings (asset_id, photo_id, kind, file_name, mime_type, size_bytes, width, height,
      upload_state, correlation_key, created_at, updated_at) VALUES (?, ?, 'image', 'old.png', 'image/png', ?, 1, 1, 'pending', ?, ?, ?)`)
      .run(assetId, assetId, image.size, `idb-asset:${assetId}`, timestamp, timestamp);

    if (scenario === "folder PUT") {
      expect((await PUT(request("PUT", `/${id}/folders`, { ...folder, label: "backend folder" }), {
        params: Promise.resolve({ id, resource: ["folders"] }),
      })).status).toBe(204);
    } else if (scenario === "edit DELETE") {
      expect((await DELETE(new Request(`http://localhost/api/sessions/${id}/edits/${assetId}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` },
      }), { params: Promise.resolve({ id, resource: ["edits", assetId] }) })).status).toBe(204);
    } else if (scenario === "source removal") {
      snapshot.folders = [];
      snapshot.edits = [];
      snapshot.assets = [];
      snapshot.sessions[0].imageCount = 0;
    } else {
      const { driveFileId } = await drive.uploadOriginal({ bytes: new Uint8Array(await image.arrayBuffer()),
        mimeType: image.type, correlationKey: `idb-asset:${assetId}` });
      for (const table of ["asset_mappings", "original_photos"]) {
        db.prepare(`UPDATE ${table} SET upload_state = 'completed', drive_file_id = ? WHERE correlation_key = ?`)
          .run(driveFileId, `idb-asset:${assetId}`);
      }
      expect((await putEdit(id, assetId, 1, 3)).status).toBe(204);
      snapshot.folders = [];
      snapshot.edits = [];
      snapshot.assets = [];
      snapshot.sessions[0].imageCount = 0;
    }

    expect((await migrateSnapshotToSqliteAndDrive(snapshot, db, drive)).assetsFailed).toEqual([]);
    expect(repo.listFolders(id)).toEqual(scenario === "source removal" ? [] : [{ ...folder, label: scenario === "folder PUT" ? "backend folder" : folder.label }]);
    expect(repo.listEdits(id)).toEqual(scenario === "folder PUT" ? snapshot.edits : scenario === "edit PUT with source removal"
      ? [{ sessionId: id, assetId, order: 3, folderNumber: 1, timestampValue: "", addressLines }] : []);
    const verified = await verifyMigration(snapshot, db, drive);
    expect(verified.issues).toEqual([]);
    expect(verified.cutoverReady).toBe(true);
    expect(finalizeMigrationCutover(migrationSnapshotHash(snapshot), verified.targetRevision!, db).status).toBe("finalized");
  });

  it.each([
    ["missing", 404, "not_found"],
    ["pending", 400, "validation_error"],
    ["no-drive-id", 400, "validation_error"],
    ["wrong-kind", 400, "validation_error"],
  ] as const)("rejects a %s Excel reference on create and update", async (assetId, status, code) => {
    insertAsset("pending", "excel", "pending");
    insertAsset("no-drive-id", "excel", "completed", null);
    insertAsset("wrong-kind", "image");
    const { id } = repo.createSession({ kind: "batch", name: "Before" });

    await expectError(await POST(request("POST", "", { kind: "batch", name: "Invalid", excelAssetId: assetId })), status, code);
    await expectError(await patchSession(id, { name: "Invalid", excelAssetId: assetId }), status, code);
    expect(repo.listSessions()).toMatchObject([{ id, name: "Before", excelAssetId: null }]);
  });

  it.each([
    ["missing", 404, "not_found"],
    ["uploading", 400, "validation_error"],
    ["no-drive-id", 400, "validation_error"],
    ["wrong-kind", 400, "validation_error"],
  ] as const)("rejects a %s image reference for an edit", async (assetId, status, code) => {
    insertAsset("uploading", "image", "uploading");
    insertAsset("no-drive-id", "image", "completed", "");
    insertAsset("wrong-kind", "excel");
    const { id } = repo.createSession({ kind: "queue", name: "Queue" });

    await expectError(await putEdit(id, assetId), status, code);
    expect(repo.listEdits(id)).toEqual([]);
  });

  it("links a completed image only after its referenced folder exists in the same session", async () => {
    const { id } = repo.createSession({ kind: "batch", name: "Batch" });
    const other = repo.createSession({ kind: "batch", name: "Other" });
    insertAsset("image", "image");

    const folder = { folderNumber: 7, label: "7", addressLines: ["A", "B", "C"] as [string, string, string], missingAddress: false };
    repo.upsertFolder({ ...folder, sessionId: other.id });
    for (const folderNumber of [null, 7, 8]) {
      await expectError(await putEdit(id, "image", folderNumber), 400, "validation_error");
    }
    expect(repo.listEdits(id)).toEqual([]);

    const response = await PUT(request("PUT", `/${id}/folders`, { ...folder, sessionId: id }), {
      params: Promise.resolve({ id, resource: ["folders"] }),
    });
    expect(response.status).toBe(204);
    expect((await putEdit(id, "image", folder.folderNumber)).status).toBe(204);
    expect(repo.listFolders(id).map(({ folderNumber }) => repo.listEdits(id).filter((item) => item.folderNumber === folderNumber)))
      .toMatchObject([[{ assetId: "image", folderNumber: 7 }]]);
  });

  it.each(["image", "excel"] as const)("reuses Drive bytes for a reselected %s with a new asset ID but not for changed bytes", async (kind) => {
    vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "fake");
    const drive = getDriveAdapter() as FakeDriveAdapter;
    const initialUploads = drive.uploadCalls;
    const mime = kind === "image" ? "image/png" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const body = new File([`contents-${kind}-A`], "first", { type: mime });
    const changed = new File([`contents-${kind}-B`], "changed", { type: mime });
    const key = await sessionContentKey(body, mime, kind);
    function upload(id: string, file: File, correlationKey: string): Promise<Response> {
      const form = new FormData();
      form.set("file", file);
      form.set("correlationKey", correlationKey);
      form.set("metadata", JSON.stringify({ assetId: id, kind, mimeType: mime, size: file.size, fileName: file.name,
        createdAt: timestamp, width: 0, height: 0 }));
      return putAsset(new Request(`http://localhost/api/sessions/assets/${id}/content`, {
        method: "PUT", body: form, headers: { Authorization: `Bearer ${accessToken}` },
      }), { params: Promise.resolve({ id }) });
    }

    const again = new File([body], "reselected", { type: mime });
    expect(await sessionContentKey(again, mime, kind)).toBe(key);
    if (kind === "image") {
      // A pre-v3 upload has a completed Drive file but no content key yet.
      await repo.saveAssetMap({ assetId: "first", kind, blob: body, mimeType: mime, size: body.size,
        fileName: body.name, createdAt: timestamp, width: 0, height: 0 }, drive);
      await expectError(await upload("first", changed, await sessionContentKey(changed, mime, kind)), 409, "conflict");
    }
    expect((await upload("first", body, key)).status).toBe(204);
    expect((await upload("refresh-new-id", again, key)).status).toBe(204);
    expect(drive.uploadCalls - initialUploads).toBe(1);
    const lookup = getDefaultDb().prepare("SELECT drive_file_id, content_key FROM asset_mappings WHERE asset_id = ?");
    expect(lookup.get("refresh-new-id")).toEqual(lookup.get("first"));

    await expectError(await upload("forged", changed, key), 400, "validation_error");
    expect((await upload("different", changed, await sessionContentKey(changed, mime, kind))).status).toBe(204);
    expect(lookup.get("different")?.drive_file_id).not.toBe(lookup.get("first")?.drive_file_id);
    expect(drive.uploadCalls - initialUploads).toBe(2);

    if (kind === "image") {
      const first = repo.createSession({ kind: "queue", name: "First" });
      const second = repo.createSession({ kind: "queue", name: "Second" });
      expect((await putEdit(first.id, "first")).status).toBe(204);
      expect((await putEdit(second.id, "refresh-new-id")).status).toBe(204);
      const sharedId = String(lookup.get("first")!.drive_file_id);
      await repo.deleteSession(first.id, () => drive);
      expect(drive.listFileIds()).toContain(sharedId);
      await repo.deleteSession(second.id, () => drive);
      expect(drive.listFileIds()).not.toContain(sharedId);
    }
  });

  it.each([
    { settings: { startValue: 7 } },
    { settings: { intraMinSeconds: 5 } },
    { settings: { afternoonEnd: null } },
    { excelInfo: { fileName: false } },
    { excelInfo: { sheetName: [] } },
    { excelInfo: { headerRowNumber: "1" } },
    { excelInfo: { rowCount: -1 } },
    { excelInfo: { duplicateStt: [1, "2"] } },
  ])("rejects invalid nested editor metadata %j", async (patch) => {
    const { id } = repo.createSession({ kind: "batch", name: "Before" });

    await expectError(await POST(request("POST", "", { kind: "batch", name: "Invalid", ...patch })), 400, "validation_error");
    await expectError(await patchSession(id, { name: "Invalid", ...patch }), 400, "validation_error");
    expect(repo.listSessions()).toMatchObject([{ id, name: "Before", settings: null, excelInfo: null }]);
  });

  it("round-trips the persisted batch settings and Excel metadata and allows clearing optional fields", async () => {
    insertAsset("excel", "excel");
    insertAsset("replacement", "excel");
    const metadata = {
      settings: {
        startValue: "", intraMinSeconds: "60", intraMaxSeconds: "120", interMinSeconds: "1200", interMaxSeconds: "1800",
        morningStart: "08:00", morningEnd: "11:30", afternoonStart: "13:00", afternoonEnd: "17:30",
      },
      excelInfo: { fileName: "addresses.xlsx", sheetName: "Addresses", headerRowNumber: 1, rowCount: 4, duplicateStt: [2] },
      excelAssetId: "excel",
    };
    const create = await POST(request("POST", "", { kind: "batch", name: "Batch", ...metadata }));
    expect(create.status).toBe(201);
    const { session } = await create.json();
    expect(session).toMatchObject(metadata);

    expect((await patchSession(session.id, { excelAssetId: "replacement" })).status).toBe(200);
    expect(repo.getSession(session.id)).toMatchObject({ ...metadata, excelAssetId: "replacement" });
    expect((await patchSession(session.id, { excelAssetId: null, excelInfo: null, settings: null })).status).toBe(200);
    expect(repo.getSession(session.id)).toMatchObject({ excelAssetId: null, excelInfo: null, settings: null });
  });

  it.each<{ kind: SessionKind; limit: number }>([
    { kind: "queue", limit: 20 },
    { kind: "batch", limit: 500 },
  ])("accepts $limit images in a $kind session and rejects one more", async ({ kind, limit }) => {
    const { id } = repo.createSession({ kind, name: "Count boundary" });
    const folder = kind === "batch" ? 1 : null;
    if (folder !== null) repo.upsertFolder({ sessionId: id, folderNumber: folder, label: "1", addressLines: ["A", "B", "C"], missingAddress: false });
    for (let index = 0; index <= limit; index += 1) insertAsset(`image-${index}`, "image");

    for (let index = 0; index < limit; index += 1) {
      expect((await putEdit(id, `image-${index}`, folder, index)).status).toBe(204);
    }
    expect((await putEdit(id, "image-0", folder, limit - 1)).status).toBe(204);
    await expectError(await putEdit(id, `image-${limit}`, folder, limit), 400, "validation_error");
    expect(repo.listEdits(id)).toHaveLength(limit);

    expect((await patchSession(id, { imageCount: limit })).status).toBe(200);
    await expectError(await patchSession(id, { imageCount: limit + 1 }), 400, "validation_error");
    expect(repo.getSession(id)?.imageCount).toBe(limit);
  });
});
