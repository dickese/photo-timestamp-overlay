import { connection, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, readJsonBody } from "@/lib/apiResponse";
import { PersistenceError, toPersistenceError } from "@/lib/persistenceErrors";
import { getDriveAdapter } from "@/lib/persistenceRepository";
import {
  isAddressLines, isNonnegativeInt, isRecord, requireCompletedSessionAsset, requireSessionImageCount,
  requireSessionInput, validSessionWrite,
} from "@/lib/sessionValidation";
import { getDefaultDb } from "@/lib/sqliteDb";
import { SqliteSessionRepository } from "@/lib/sqliteSessionRepository";
import type { EditRecord, FolderRecord, SessionPatch } from "@/types/session";

type Context = { params: Promise<{ id: string; resource?: string[] }> };

function pathError(): never {
  throw new PersistenceError("not_found", "Không tìm thấy tài nguyên phiên.");
}

export async function GET(request: Request, { params }: Context) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const { id, resource = [] } = await params;
    const repo = new SqliteSessionRepository(getDefaultDb());
    if (!resource.length) {
      const session = repo.getSession(id);
      return session ? NextResponse.json({ session }) : pathError();
    }
    if (resource.length === 1 && resource[0] === "edits") return NextResponse.json({ items: repo.listEdits(id) });
    if (resource.length === 1 && resource[0] === "folders") return NextResponse.json({ items: repo.listFolders(id) });
    return pathError();
  } catch (error) {
    return apiErrorResponse(error, "đọc phiên");
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const { id, resource } = await params;
    if (resource?.length) return pathError();
    const body = await readJsonBody<unknown>(request);
    requireSessionInput(isRecord(body) && validSessionWrite(body), "Metadata phiên không hợp lệ.");
    const patch: SessionPatch = {};
    for (const key of ["name", "imageCount", "settings", "excelInfo", "excelAssetId"] as const) {
      if (key in body) Object.assign(patch, { [key]: body[key] });
    }
    const db = getDefaultDb();
    const repo = new SqliteSessionRepository(db);
    const existing = repo.getSession(id);
    if (!existing) return pathError();
    if (patch.imageCount !== undefined) requireSessionImageCount(existing.kind, patch.imageCount);
    if (patch.excelAssetId != null) requireCompletedSessionAsset(db, patch.excelAssetId, "excel");
    const session = repo.updateSession(id, patch);
    return session ? NextResponse.json({ session }) : pathError();
  } catch (error) {
    return apiErrorResponse(error, "cập nhật phiên");
  }
}

export async function PUT(request: Request, { params }: Context) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const { id, resource = [] } = await params;
    if (resource.length !== 1 || !["edits", "folders"].includes(resource[0])) return pathError();
    const body = await readJsonBody<unknown>(request);
    requireSessionInput(isRecord(body) && body.sessionId === id && isAddressLines(body.addressLines), "Metadata ảnh/thư mục không hợp lệ.");
    const db = getDefaultDb();
    const repo = new SqliteSessionRepository(db);
    const session = repo.getSession(id);
    if (!session) return pathError();
    if (resource[0] === "edits") {
      requireSessionInput(typeof body.assetId === "string" && body.assetId.trim().length > 0 && isNonnegativeInt(body.order) &&
        (body.folderNumber === null || isNonnegativeInt(body.folderNumber)) && typeof body.timestampValue === "string", "Metadata ảnh không hợp lệ.");
      requireSessionInput(session.kind !== "batch" || body.folderNumber !== null, "Ảnh của phiên theo lô phải thuộc một thư mục.");
      requireCompletedSessionAsset(db, body.assetId, "image");
      if (body.folderNumber !== null) {
        requireSessionInput(db.prepare("SELECT 1 FROM folders WHERE session_id = ? AND folder_number = ?").get(id, body.folderNumber),
          "Thư mục không thuộc phiên này.");
      }
      const count = db.prepare("SELECT COUNT(*) AS count FROM edits WHERE session_id = ? AND asset_id <> ?").get(id, body.assetId);
      requireSessionImageCount(session.kind, Number(count?.count) + 1);
      repo.upsertEdit(body as unknown as EditRecord);
    } else {
      requireSessionInput(isNonnegativeInt(body.folderNumber) && typeof body.label === "string" &&
        typeof body.missingAddress === "boolean", "Metadata thư mục không hợp lệ.");
      repo.upsertFolder(body as unknown as FolderRecord);
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    return apiErrorResponse(toPersistenceError(error, "db_error", "lưu metadata phiên"), "lưu metadata phiên");
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const { id, resource = [] } = await params;
    const repo = new SqliteSessionRepository(getDefaultDb());
    if (!resource.length) await repo.deleteSession(id, getDriveAdapter);
    else if (resource.length === 2 && resource[0] === "edits") {
      repo.deleteEdit(id, resource[1]);
      await repo.drainCleanupJobs(getDriveAdapter);
    } else return pathError();
    return new Response(null, { status: 204 });
  } catch (error) {
    return apiErrorResponse(error, "xóa dữ liệu phiên");
  }
}
