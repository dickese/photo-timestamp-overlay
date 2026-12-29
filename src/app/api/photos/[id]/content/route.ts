import { connection } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import {
  getDriveAdapter,
  getDefaultRepository,
} from "@/lib/persistenceRepository";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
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
    if (!photo.driveFileId) {
      throw new PersistenceError(
        "remote_file_missing",
        `Ảnh gốc '${id}' chưa có driveFileId trên Google Drive.`,
      );
    }

    const drive = getDriveAdapter(repo);
    const { bytes, mimeType } = await drive.downloadOriginal(photo.driveFileId);

    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": photo.mimeType || mimeType || "application/octet-stream",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment",
      },
    });
  } catch (error) {
    return apiErrorResponse(error, "tải bytes ảnh gốc");
  }
}
