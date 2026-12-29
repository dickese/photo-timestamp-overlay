import { connection } from "next/server";
import { apiErrorResponse } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import {
  createConfiguredDriveAdapter,
  getDefaultRepository,
} from "@/lib/persistenceRepository";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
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

    const drive = createConfiguredDriveAdapter(repo);
    const { bytes, mimeType } = await drive.downloadOriginal(photo.driveFileId);

    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": photo.mimeType || mimeType || "application/octet-stream",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return apiErrorResponse(error, "tải bytes ảnh gốc");
  }
}
