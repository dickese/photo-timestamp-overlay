import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_ENV } from "../../../lib/apiAuth";
import { closeDefaultDb, DB_PATH_ENV, getDefaultDb } from "../../../lib/sqliteDb";
import { SqliteSessionRepository } from "../../../lib/sqliteSessionRepository";
import type { AssetKind, SessionKind } from "../../../types/session";
import { PATCH, PUT } from "./[id]/[[...resource]]/route";
import { POST } from "./route";

// Resolve the Next.js aliases to the real modules in Vitest's default configuration.
vi.mock("@/lib/apiResponse", () => import("../../../lib/apiResponse"));
vi.mock("@/lib/apiRouteAuth", () => import("../../../lib/apiRouteAuth"));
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
    for (const folderNumber of [7, 8]) {
      await expectError(await putEdit(id, "image", folderNumber), 400, "validation_error");
    }
    expect(repo.listEdits(id)).toEqual([]);

    const response = await PUT(request("PUT", `/${id}/folders`, { ...folder, sessionId: id }), {
      params: Promise.resolve({ id, resource: ["folders"] }),
    });
    expect(response.status).toBe(204);
    expect((await putEdit(id, "image", folder.folderNumber)).status).toBe(204);
    expect(repo.listEdits(id)).toMatchObject([{ assetId: "image", folderNumber: 7 }]);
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
    for (let index = 0; index <= limit; index += 1) insertAsset(`image-${index}`, "image");

    for (let index = 0; index < limit; index += 1) {
      expect((await putEdit(id, `image-${index}`, null, index)).status).toBe(204);
    }
    expect((await putEdit(id, "image-0", null, limit - 1)).status).toBe(204);
    await expectError(await putEdit(id, `image-${limit}`, null, limit), 400, "validation_error");
    expect(repo.listEdits(id)).toHaveLength(limit);

    expect((await patchSession(id, { imageCount: limit })).status).toBe(200);
    await expectError(await patchSession(id, { imageCount: limit + 1 }), 400, "validation_error");
    expect(repo.getSession(id)?.imageCount).toBe(limit);
  });
});
