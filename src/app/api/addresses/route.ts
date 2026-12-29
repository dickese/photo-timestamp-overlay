import { connection, type NextRequest, NextResponse } from "next/server";
import {
  apiErrorResponse,
  parseOptionalLimit,
  readJsonBody,
} from "@/lib/apiResponse";
import { getDefaultRepository } from "@/lib/persistenceRepository";
import type { CreateSavedAddressInput } from "@/types/persistence";

export async function GET(request: NextRequest): Promise<NextResponse> {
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
  try {
    const body = await readJsonBody<CreateSavedAddressInput>(request);
    const repo = getDefaultRepository();
    const address = repo.createSavedAddress(body);
    return NextResponse.json({ address }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, "tạo địa chỉ đã lưu");
  }
}
