import { connection, NextResponse } from "next/server";
import { apiErrorResponse, readJsonBody } from "@/lib/apiResponse";
import { isRecord, requireSessionInput, validSessionPatch } from "@/lib/sessionValidation";
import { getDefaultDb } from "@/lib/sqliteDb";
import { SqliteSessionRepository } from "@/lib/sqliteSessionRepository";
import type { CreateSessionInput } from "@/types/session";

export async function GET() {
  try {
    await connection();
    return NextResponse.json({ items: new SqliteSessionRepository(getDefaultDb()).listSessions() });
  } catch (error) {
    return apiErrorResponse(error, "đọc các phiên");
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody<unknown>(request);
    requireSessionInput(isRecord(body) && typeof body.name === "string" && (body.kind === "queue" || body.kind === "batch") &&
      validSessionPatch(body), "Phiên không hợp lệ.");
    const session = new SqliteSessionRepository(getDefaultDb()).createSession(body as unknown as CreateSessionInput);
    return NextResponse.json({ session }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, "tạo phiên");
  }
}
