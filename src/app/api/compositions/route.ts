import { connection, type NextRequest, NextResponse } from "next/server";
import {
  apiErrorResponse,
  parseOptionalLimit,
  readJsonBody,
} from "@/lib/apiResponse";
import { getDefaultRepository } from "@/lib/persistenceRepository";
import type { CreateCompositionInput } from "@/types/persistence";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    await connection();
    const limit = parseOptionalLimit(request.nextUrl.searchParams.get("limit"), 100);
    const repo = getDefaultRepository();
    const items = repo.listCompositions(limit);
    return NextResponse.json({ items });
  } catch (error) {
    return apiErrorResponse(error, "liệt kê compositions");
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const body = await readJsonBody<CreateCompositionInput>(request);
    const repo = getDefaultRepository();
    const composition = repo.createComposition(body);
    return NextResponse.json({ composition }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, "tạo composition");
  }
}
