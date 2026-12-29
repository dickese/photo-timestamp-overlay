import { connection, type NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, parseOptionalLimit } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import {
  getDriveAdapter,
  getDefaultRepository,
} from "@/lib/persistenceRepository";

function parseOptionalIntField(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new PersistenceError(
      "validation_error",
      "Kích thước ảnh (width/height) phải là số nguyên không âm.",
    );
  }
  return parsed;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const limit = parseOptionalLimit(request.nextUrl.searchParams.get("limit"), 100);
    const repo = getDefaultRepository();
    const items = repo.listOriginalPhotos(limit);
    return NextResponse.json({ items });
  } catch (error) {
    return apiErrorResponse(error, "liệt kê ảnh gốc");
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const correlationKeyRaw = formData.get("correlationKey");

    if (!(file instanceof File)) {
      throw new PersistenceError(
        "validation_error",
        "Thiếu trường file ảnh gốc ('file') trong multipart/form-data.",
      );
    }

    if (
      typeof correlationKeyRaw !== "string" ||
      correlationKeyRaw.trim().length === 0
    ) {
      throw new PersistenceError(
        "validation_error",
        "Thiếu 'correlationKey' để đảm bảo tải lên idempotent.",
      );
    }

    const mimeType = file.type || "application/octet-stream";
    const width = parseOptionalIntField(formData.get("width"));
    const height = parseOptionalIntField(formData.get("height"));
    const idRaw = formData.get("id");
    const id =
      typeof idRaw === "string" && idRaw.trim().length > 0
        ? idRaw.trim()
        : undefined;

    const repo = getDefaultRepository();
    const correlationKey = correlationKeyRaw.trim();

    // Fast path: if already uploaded and completed, skip initializing Drive adapter.
    const existing = repo.getOriginalPhotoByCorrelationKey(correlationKey);
    if (existing && existing.uploadState === "completed" && existing.driveFileId) {
      return NextResponse.json({ photo: existing, uploaded: false }, { status: 200 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const drive = getDriveAdapter(repo);
    const { photo, uploaded } = await repo.uploadOriginalPhotoIdempotent(
      {
        id,
        bytes,
        mimeType,
        fileName: file.name || undefined,
        width,
        height,
        correlationKey,
      },
      drive,
    );

    return NextResponse.json(
      { photo, uploaded },
      { status: uploaded ? 201 : 200 },
    );
  } catch (error) {
    return apiErrorResponse(error, "tải ảnh gốc lên");
  }
}
