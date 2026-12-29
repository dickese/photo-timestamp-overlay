import { connection, type NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import {
  apiErrorResponse,
  parseOptionalLimit,
  readJsonBody,
} from "@/lib/apiResponse";
import { getDefaultRepository } from "@/lib/persistenceRepository";
import { PersistenceError } from "@/lib/persistenceErrors";
import { DEFAULT_OVERLAY_CONFIG } from "@/types/overlay";
import type { CreateCompositionInput } from "@/types/persistence";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const limit = parseOptionalLimit(request.nextUrl.searchParams.get("limit"), 100);
    const repo = getDefaultRepository();
    const items = repo.listCompositions(limit);
    return NextResponse.json({ items });
  } catch (error) {
    return apiErrorResponse(error, "liệt kê compositions");
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const body = await readJsonBody<CreateCompositionInput>(request);
    const repo = getDefaultRepository();
    if (!body || typeof body !== "object" || (body.id !== undefined && typeof body.id !== "string")) {
      throw new PersistenceError("validation_error", "Composition không hợp lệ.");
    }
    const existing = body.id ? repo.getCompositionById(body.id.trim()) : null;
    if (existing) {
      const config = body.overlayConfig ?? DEFAULT_OVERLAY_CONFIG;
      if (existing.photoId !== body.photoId || existing.addressId !== body.addressId || existing.overlayTimestamp !== body.overlayTimestamp ||
          !Object.keys(DEFAULT_OVERLAY_CONFIG).every((key) => existing.overlayConfig[key as keyof typeof config] === config[key as keyof typeof config])) {
        throw new PersistenceError("conflict", "Mã composition đã được dùng cho composition khác.");
      }
      return NextResponse.json({ composition: existing });
    }
    const composition = repo.createComposition(body);
    return NextResponse.json({ composition }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, "tạo composition");
  }
}
