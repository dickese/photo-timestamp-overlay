import { connection, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, readJsonBody } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import { getDefaultRepository } from "@/lib/persistenceRepository";
import type { UpdateCompositionInput } from "@/types/persistence";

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
    const composition = repo.getCompositionById(id);
    if (!composition) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy composition với id='${id}'.`,
      );
    }
    return NextResponse.json({ composition });
  } catch (error) {
    return apiErrorResponse(error, "đọc composition");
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
    const body = await readJsonBody<UpdateCompositionInput>(request);
    const repo = getDefaultRepository();
    const composition = repo.updateComposition(id, body);
    return NextResponse.json({ composition });
  } catch (error) {
    return apiErrorResponse(error, "cập nhật composition");
  }
}
