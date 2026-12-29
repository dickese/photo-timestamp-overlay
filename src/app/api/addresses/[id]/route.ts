import { connection, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, readJsonBody } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import { getDefaultRepository } from "@/lib/persistenceRepository";
import type { UpdateSavedAddressInput } from "@/types/persistence";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const { id } = await params;
    const repo = getDefaultRepository();
    const address = repo.getSavedAddressById(id);
    if (!address) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy địa chỉ với id='${id}'.`,
      );
    }
    return NextResponse.json({ address });
  } catch (error) {
    return apiErrorResponse(error, "đọc địa chỉ đã lưu");
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    const body = await readJsonBody<UpdateSavedAddressInput>(request);
    const repo = getDefaultRepository();
    const address = repo.updateSavedAddress(id, body);
    return NextResponse.json({ address });
  } catch (error) {
    return apiErrorResponse(error, "cập nhật địa chỉ đã lưu");
  }
}
