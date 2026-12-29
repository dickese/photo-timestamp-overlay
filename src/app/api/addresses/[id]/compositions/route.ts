import { connection, type NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { apiErrorResponse, parseOptionalLimit } from "@/lib/apiResponse";
import { PersistenceError } from "@/lib/persistenceErrors";
import { getDefaultRepository } from "@/lib/persistenceRepository";

// Opaque transport format for the last emitted (timestamp, id) pair.
function parseCursor(raw: string | null): [string, string] | undefined {
  if (raw === null) return;
  try {
    const bytes = Buffer.from(raw, "base64url");
    if (bytes.toString("base64url") !== raw) throw new Error("Invalid encoding");
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "string")) {
      return [value[0], value[1]];
    }
  } catch {
    // Malformed cursors are a client error, not a database failure.
  }
  throw new PersistenceError("validation_error", "Cursor không hợp lệ.");
}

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
    const cursor = parseCursor(request.nextUrl.searchParams.get("cursor"));
    const repo = getDefaultRepository();

    const address = repo.getSavedAddressById(id);
    if (!address) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy địa chỉ với id='${id}'.`,
      );
    }

    if (limit === undefined && !cursor) {
      return NextResponse.json({ addressId: id, items: repo.compositionsByAddress(id), nextCursor: null });
    }
    const { items, nextCursor } = repo.pageCompositionsByAddress(id, limit ?? 100, cursor);
    return NextResponse.json({ addressId: id, items, nextCursor: nextCursor && Buffer.from(JSON.stringify(nextCursor)).toString("base64url") });
  } catch (error) {
    return apiErrorResponse(error, "truy vấn compositions theo địa chỉ");
  }
}
