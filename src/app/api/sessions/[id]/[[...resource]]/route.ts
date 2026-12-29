import { connection, NextResponse } from "next/server";
import { apiErrorResponse, readJsonBody } from "@/lib/apiResponse";
import { PersistenceError, toPersistenceError } from "@/lib/persistenceErrors";
import { getDriveAdapter } from "@/lib/persistenceRepository";
import { isAddressLines, isNonnegativeInt, isRecord, requireSessionInput, validSessionPatch } from "@/lib/sessionValidation";
import { getDefaultDb } from "@/lib/sqliteDb";
import { SqliteSessionRepository } from "@/lib/sqliteSessionRepository";
import type { EditRecord, FolderRecord, SessionPatch } from "@/types/session";

type Context = { params: Promise<{ id: string; resource?: string[] }> };

function pathError(): never {
  throw new PersistenceError("not_found", "Không tìm thấy tài nguyên phiên.");
}

export async function GET(_request: Request, { params }: Context) {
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
  try {
    const { id, resource } = await params;
    if (resource?.length) return pathError();
    const body = await readJsonBody<unknown>(request);
    requireSessionInput(isRecord(body) && validSessionPatch(body), "Metadata phiên không hợp lệ.");
    const patch: SessionPatch = {};
    for (const key of ["name", "imageCount", "settings", "excelInfo", "excelAssetId"] as const) {
      if (key in body) Object.assign(patch, { [key]: body[key] });
    }
    const session = new SqliteSessionRepository(getDefaultDb()).updateSession(id, patch);
    return session ? NextResponse.json({ session }) : pathError();
  } catch (error) {
    return apiErrorResponse(error, "cập nhật phiên");
  }
}

export async function PUT(request: Request, { params }: Context) {
  try {
    const { id, resource = [] } = await params;
    if (resource.length !== 1 || !["edits", "folders"].includes(resource[0])) return pathError();
    const body = await readJsonBody<unknown>(request);
    requireSessionInput(isRecord(body) && body.sessionId === id && isAddressLines(body.addressLines), "Metadata ảnh/thư mục không hợp lệ.");
    const repo = new SqliteSessionRepository(getDefaultDb());
    if (!repo.getSession(id)) return pathError();
    if (resource[0] === "edits") {
      requireSessionInput(typeof body.assetId === "string" && body.assetId.length > 0 && isNonnegativeInt(body.order) &&
        (body.folderNumber === null || isNonnegativeInt(body.folderNumber)) && typeof body.timestampValue === "string", "Metadata ảnh không hợp lệ.");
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

export async function DELETE(_request: Request, { params }: Context) {
  try {
    const { id, resource = [] } = await params;
    const repo = new SqliteSessionRepository(getDefaultDb());
    if (!resource.length) await repo.deleteSession(id, getDriveAdapter);
    else if (resource.length === 2 && resource[0] === "edits") repo.deleteEdit(id, resource[1]);
    else return pathError();
    return new Response(null, { status: 204 });
  } catch (error) {
    return apiErrorResponse(error, "xóa dữ liệu phiên");
  }
}
