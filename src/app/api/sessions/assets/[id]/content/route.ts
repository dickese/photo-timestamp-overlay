import { connection } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import { getDriveAdapter } from "@/lib/persistenceRepository";
import { isNonnegativeInt, isRecord, requireSessionInput } from "@/lib/sessionValidation";
import { getDefaultDb } from "@/lib/sqliteDb";
import { sessionAssetKey, SqliteSessionRepository } from "@/lib/sqliteSessionRepository";
import type { AssetMetadata } from "@/types/session";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    await connection();
    const { id } = await params;
    const asset = await new SqliteSessionRepository(getDefaultDb()).getAssetBlob(id, getDriveAdapter);
    if (!asset) throw new PersistenceError("not_found", "Không tìm thấy tệp phiên.");
    return new Response(Buffer.from(asset.bytes), { headers: {
      "Content-Type": asset.metadata.mimeType,
      "X-Asset-Metadata": encodeURIComponent(JSON.stringify(asset.metadata)),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "attachment",
    } });
  } catch (error) {
    return apiErrorResponse(error, "tải tệp phiên");
  }
}

export async function PUT(request: Request, { params }: Context) {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const raw = form?.get("metadata");
    requireSessionInput(file instanceof File && typeof raw === "string" && form?.get("correlationKey") === sessionAssetKey(id), "Thiếu tệp, metadata hoặc mã tải lên phiên.");
    let metadata: unknown;
    try { metadata = JSON.parse(raw); } catch { throw new PersistenceError("validation_error", "Metadata tệp không phải JSON hợp lệ."); }
    requireSessionInput(isRecord(metadata) && metadata.assetId === id && metadata.size === file.size &&
      (metadata.kind === "image" || metadata.kind === "excel") && typeof metadata.mimeType === "string" &&
      /^[\w.+-]+\/[\w.+-]+$/.test(metadata.mimeType) && typeof metadata.fileName === "string" && metadata.fileName.length <= 512 &&
      typeof metadata.createdAt === "string" && !Number.isNaN(Date.parse(metadata.createdAt)) &&
      isNonnegativeInt(metadata.width) && isNonnegativeInt(metadata.height), "Metadata tệp không hợp lệ.");
    await new SqliteSessionRepository(getDefaultDb()).saveAssetMap({ ...metadata as unknown as AssetMetadata, blob: file }, getDriveAdapter());
    return new Response(null, { status: 204 });
  } catch (error) {
    return apiErrorResponse(error, "lưu tệp phiên");
  }
}
