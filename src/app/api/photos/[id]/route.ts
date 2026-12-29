import { connection, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import { getDefaultRepository } from "@/lib/persistenceRepository";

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
    const photo = repo.getOriginalPhotoById(id);
    if (!photo) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy ảnh gốc với id='${id}'.`,
      );
    }
    return NextResponse.json({ photo });
  } catch (error) {
    return apiErrorResponse(error, "đọc thông tin ảnh gốc");
  }
}
