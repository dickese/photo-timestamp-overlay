import { connection, type NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, parseOptionalLimit } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import { getDefaultRepository } from "@/lib/persistenceRepository";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const { id } = await params;
    const limit = parseOptionalLimit(request.nextUrl.searchParams.get("limit"));
    const repo = getDefaultRepository();

    const address = repo.getSavedAddressById(id);
    if (!address) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy địa chỉ với id='${id}'.`,
      );
    }

    const items = repo.compositionsByAddress(id, limit);
    return NextResponse.json({ addressId: id, items });
  } catch (error) {
    return apiErrorResponse(error, "truy vấn compositions theo địa chỉ");
  }
}
