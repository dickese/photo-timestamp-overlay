import { connection, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, readJsonBody } from "@/lib/apiResponse";
import { getDriveAdapter } from "@/lib/persistenceRepository";
import { isRecord, requireCompletedSessionAsset, requireSessionInput, validSessionWrite } from "@/lib/sessionValidation";
import { getDefaultDb } from "@/lib/sqliteDb";
import { SqliteSessionRepository } from "@/lib/sqliteSessionRepository";

export async function GET(request: Request) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const repo = new SqliteSessionRepository(getDefaultDb());
    await repo.drainCleanupJobs(getDriveAdapter);
    return NextResponse.json({ items: repo.listSessions() });
  } catch (error) {
    return apiErrorResponse(error, "đọc các phiên");
  }
}

export async function POST(request: Request) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const body = await readJsonBody<unknown>(request);
    requireSessionInput(isRecord(body) && validSessionWrite(body) && typeof body.name === "string" &&
      (body.kind === "queue" || body.kind === "batch"), "Phiên không hợp lệ.");
    const { name, kind, settings, excelInfo, excelAssetId } = body;
    const db = getDefaultDb();
    if (excelAssetId != null) requireCompletedSessionAsset(db, excelAssetId, "excel");
    const session = new SqliteSessionRepository(db).createSession({ name, kind, settings, excelInfo, excelAssetId });
    return NextResponse.json({ session }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, "tạo phiên");
  }
}
