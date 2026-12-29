import { connection, type NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import {
  apiErrorResponse,
  parseOptionalLimit,
  readJsonBody,
} from "@/lib/apiResponse";
import { getDefaultRepository } from "@/lib/persistenceRepository";
import { PersistenceError } from "@/lib/persistenceErrors";
import type { CreateSavedAddressInput } from "@/types/persistence";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const sp = request.nextUrl.searchParams;
    const limit = parseOptionalLimit(sp.get("limit"), 100);
    const repo = getDefaultRepository();
    const items = repo.listSavedAddresses({
      search: sp.get("q") ?? undefined,
      provinceCode: sp.get("provinceCode") ?? undefined,
      wardCode: sp.get("wardCode") ?? undefined,
      limit,
    });
    return NextResponse.json({ items });
  } catch (error) {
    return apiErrorResponse(error, "liệt kê địa chỉ đã lưu");
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const body = await readJsonBody<CreateSavedAddressInput>(request);
    const repo = getDefaultRepository();
    if (!body || typeof body !== "object" || (body.id !== undefined && typeof body.id !== "string")) {
      throw new PersistenceError("validation_error", "Địa chỉ không hợp lệ.");
    }
    const existing = body.id ? repo.getSavedAddressById(body.id.trim()) : null;
    if (existing) {
      const sameAddress = existing.streetLine === body.streetLine?.trim() && existing.wardName === body.wardName?.trim() &&
        existing.provinceName === body.provinceName?.trim() && existing.wardCode === (body.wardCode?.trim() || null) &&
        existing.provinceCode === (body.provinceCode?.trim() || null) && existing.legacyRegionText === (body.legacyRegionText?.trim() || null) &&
        JSON.stringify(existing.historicalNames) === JSON.stringify(body.historicalNames ?? null);
      if (!sameAddress) throw new PersistenceError("conflict", "Mã địa chỉ đã được dùng cho địa chỉ khác.");
      return NextResponse.json({ address: existing });
    }
    const address = repo.createSavedAddress(body);
    return NextResponse.json({ address }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, "tạo địa chỉ đã lưu");
  }
}
