import { NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse } from "@/lib/apiResponse";
import type { IndexedDbMigrationSnapshot } from "@/lib/legacySessionSnapshot";
import {
  finalizeMigrationCutover,
  migrateSnapshotToSqliteAndDrive,
  migrationSnapshotHash,
  verifyMigration,
} from "@/lib/migrationEngine";
import { PersistenceError, toPersistenceError } from "@/lib/persistenceErrors";
import { getDriveAdapter } from "@/lib/persistenceRepository";
import { isAddressLines, isNonnegativeInt, isRecord, requireSessionInput, validSessionPatch } from "@/lib/sessionValidation";
import { getDefaultDb } from "@/lib/sqliteDb";
import type { AssetMetadata } from "@/types/session";

const state = globalThis as typeof globalThis & { photoOverlayMigrationInProgress?: boolean };
const text = (value: unknown): value is string => typeof value === "string";
const id = (value: unknown): value is string => text(value) && value.trim().length > 0 && value.length <= 512;
const date = (value: unknown) => text(value) && !Number.isNaN(Date.parse(value));

function unique(keys: string[]) {
  return new Set(keys).size === keys.length;
}

async function parseSnapshot(request: Request): Promise<IndexedDbMigrationSnapshot> {
  const form = await request.formData().catch(() => null);
  const manifest = form?.get("snapshot");
  requireSessionInput(form && typeof manifest === "string", "Thiếu manifest dữ liệu phiên cũ.");
  let raw: unknown;
  try { raw = JSON.parse(manifest); } catch { throw new PersistenceError("validation_error", "Manifest dữ liệu cũ không phải JSON hợp lệ."); }
  requireSessionInput(isRecord(raw) && Array.isArray(raw.sessions) && Array.isArray(raw.assets) && Array.isArray(raw.edits) &&
    Array.isArray(raw.folders), "Manifest dữ liệu phiên cũ không hợp lệ.");
  const { sessions, edits, folders } = raw as unknown as IndexedDbMigrationSnapshot;
  requireSessionInput(sessions.every((s) => isRecord(s) && id(s.id) && text(s.name) && (s.kind === "queue" || s.kind === "batch") &&
    isNonnegativeInt(s.imageCount) && date(s.createdAt) && date(s.updatedAt) && validSessionPatch(s)), "Phiên trong dữ liệu cũ không hợp lệ.");
  requireSessionInput(edits.every((e) => isRecord(e) && id(e.sessionId) && id(e.assetId) && isNonnegativeInt(e.order) &&
    (e.folderNumber === null || isNonnegativeInt(e.folderNumber)) && text(e.timestampValue) && isAddressLines(e.addressLines)), "Edit trong dữ liệu cũ không hợp lệ.");
  requireSessionInput(folders.every((f) => isRecord(f) && id(f.sessionId) && isNonnegativeInt(f.folderNumber) && text(f.label) &&
    isAddressLines(f.addressLines) && typeof f.missingAddress === "boolean"), "Thư mục trong dữ liệu cũ không hợp lệ.");
  const assets = raw.assets.map((entry: unknown, index) => {
    const blob = form.get(`asset-${index}`);
    requireSessionInput(isRecord(entry) && blob instanceof File && id(entry.assetId) && entry.size === blob.size &&
      text(entry.fileName) && entry.fileName.length <= 512 && text(entry.mimeType) && /^[\w.+-]+\/[\w.+-]+$/.test(entry.mimeType) &&
      (entry.kind === "image" || entry.kind === "excel") && isNonnegativeInt(entry.width) && isNonnegativeInt(entry.height) &&
      date(entry.createdAt), `Tệp phiên cũ số ${index + 1} không hợp lệ.`);
    return { ...entry as unknown as AssetMetadata, blob };
  });
  requireSessionInput(unique(sessions.map((s) => s.id)) && unique(assets.map((a) => a.assetId)) &&
    unique(edits.map((e) => JSON.stringify([e.sessionId, e.assetId]))) && unique(folders.map((f) => JSON.stringify([f.sessionId, f.folderNumber]))),
  "Dữ liệu phiên cũ chứa mã định danh trùng lặp.");
  const sessionIds = new Set(sessions.map((s) => s.id));
  const assetKinds = new Map(assets.map((asset) => [asset.assetId, asset.kind]));
  const folderKeys = new Set(folders.map((f) => JSON.stringify([f.sessionId, f.folderNumber])));
  requireSessionInput(folders.every((f) => sessionIds.has(f.sessionId)) &&
    edits.every((e) => sessionIds.has(e.sessionId) && assetKinds.get(e.assetId) === "image" &&
      (e.folderNumber === null || folderKeys.has(JSON.stringify([e.sessionId, e.folderNumber])))) &&
    sessions.every((s) => !s.excelAssetId || assetKinds.get(s.excelAssetId) === "excel"),
  "Dữ liệu phiên cũ có tham chiếu thiếu. Không thay đổi dữ liệu nguồn.");
  return { sessions, assets, edits, folders };
}

export async function POST(request: Request) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  let locked = false;
  try {
    const origin = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    // Next can normalize the request URL to its internal hostname. For older
    // browsers without Fetch Metadata, compare with the actual HTTP Host.
    const sameHost = !origin || (URL.canParse(origin) && new URL(origin).host === request.headers.get("Host"));
    requireSessionInput(site === "same-origin" || (!site && sameHost),
      "Yêu cầu di chuyển phải đến từ cùng ứng dụng.");
    if (state.photoOverlayMigrationInProgress) throw new PersistenceError("conflict", "Một lượt di chuyển đang chạy. Hãy thử lại sau.");
    state.photoOverlayMigrationInProgress = locked = true;
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.startsWith("application/json")) {
      // Same authenticated route/mode: irreversible cutover acknowledgement sent by
      // the browser only after its locked read-side recheck succeeded and before
      // destructive local deletion of the legacy IndexedDB database.
      let body: unknown;
      try { body = await request.json(); } catch { throw new PersistenceError("validation_error", "Nội dung yêu cầu JSON không hợp lệ."); }
      requireSessionInput(isRecord(body) && body.mode === "finalize" && typeof body.snapshotHash === "string" &&
        /^[0-9a-f]{64}$/.test(body.snapshotHash) && typeof body.targetRevision === "string" &&
        /^[0-9a-f]{64}$/.test(body.targetRevision), "Yêu cầu hoàn tất chuyển đổi không hợp lệ.");
      const migration = finalizeMigrationCutover(body.snapshotHash, body.targetRevision, getDefaultDb());
      return NextResponse.json({ finalized: true, status: migration.status, snapshotHash: body.snapshotHash });
    }
    const snapshot = await parseSnapshot(request);
    const snapshotHash = migrationSnapshotHash(snapshot);
    const db = getDefaultDb();
    // No credentials are needed to retire a legacy database that contains no assets.
    const none = () => { throw new Error("No migration asset expected"); };
    const drive = snapshot.assets.length ? getDriveAdapter() : { uploadOriginal: none, downloadOriginal: none, deleteOriginal: none };
    const summary = await migrateSnapshotToSqliteAndDrive(snapshot, db, drive);
    const verification = await verifyMigration(snapshot, db, drive);
    if (!verification.ok || !verification.cutoverReady || summary.assetsFailed.length) {
      const failure = summary.assetsFailed[0];
      return NextResponse.json({ error: {
        code: failure?.code ?? "migration_verification_failed",
        message: failure?.message ?? verification.issues[0]?.message ?? "Không xác minh được dữ liệu di chuyển.",
      }, summary, verification }, { status: failure ? new PersistenceError(failure.code, failure.message).httpStatus : 422 });
    }
    return NextResponse.json({ summary, verification, snapshotHash });
  } catch (error) {
    return apiErrorResponse(toPersistenceError(error, "db_error", "di chuyển phiên cũ"), "di chuyển phiên cũ");
  } finally {
    if (locked) state.photoOverlayMigrationInProgress = false;
  }
}
