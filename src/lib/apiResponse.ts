/**
 * Shared JSON/error response helpers for Next.js Route Handlers under `src/app/api/`.
 * Ensures errors always return structured JSON with a typed `code` and never leak
 * secrets, stack traces, or raw SQLite/OAuth payloads.
 */
import { NextResponse } from "next/server";
import { isPersistenceError, PersistenceError } from "./persistenceErrors";

export function apiErrorResponse(error: unknown, context: string): NextResponse {
  if (isPersistenceError(error)) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.httpStatus },
    );
  }

  return NextResponse.json(
    {
      error: {
        code: "db_error",
        message: `Đã xảy ra lỗi phía máy chủ khi ${context}.`,
      },
    },
    { status: 500 },
  );
}

export async function readJsonBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch (error) {
    throw new PersistenceError(
      "validation_error",
      "Nội dung yêu cầu JSON không hợp lệ.",
      { cause: error },
    );
  }
}

export function parseOptionalLimit(
  raw: string | null,
  defaultLimit?: number,
): number | undefined {
  if (raw === null || raw.trim() === "") return defaultLimit;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new PersistenceError(
      "validation_error",
      "Tham số 'limit' phải là số nguyên từ 1 đến 500.",
    );
  }
  return parsed;
}
