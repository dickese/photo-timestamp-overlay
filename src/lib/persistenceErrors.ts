/**
 * Typed persistence error boundary for FEAT-005 (SQLite + Google Drive + Migration).
 *
 * Pure module with no Node.js or DOM imports so error types and HTTP status
 * mappings can be shared across server services, Route Handlers, and tests.
 */
import type { PersistenceErrorCode } from "../types/persistence";

const HTTP_STATUS_BY_CODE: Record<PersistenceErrorCode, number> = {
  auth_required: 401,
  auth_revoked: 401,
  remote_file_missing: 404,
  drive_storage_full: 507,
  rate_limited: 429,
  transient_network: 503,
  db_error: 500,
  config_error: 500,
  validation_error: 400,
  not_found: 404,
  conflict: 409,
  migration_verification_failed: 422,
};

export function httpStatusForErrorCode(code: PersistenceErrorCode): number {
  return HTTP_STATUS_BY_CODE[code] ?? 500;
}

export class PersistenceError extends Error {
  readonly code: PersistenceErrorCode;
  readonly httpStatus: number;

  constructor(
    code: PersistenceErrorCode,
    message: string,
    options?: { cause?: unknown; httpStatus?: number },
  ) {
    super(message);
    this.name = "PersistenceError";
    this.code = code;
    this.httpStatus = options?.httpStatus ?? httpStatusForErrorCode(code);
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isPersistenceError(error: unknown): error is PersistenceError {
  return error instanceof PersistenceError;
}

/**
 * Classifies an HTTP/API error response from Google OAuth or Google Drive API v3
 * without embedding raw tokens or secret payloads in the error message.
 */
export function classifyDriveHttpError(
  status: number,
  bodyText: string,
  context: string,
): PersistenceError {
  const lower = bodyText.toLowerCase();

  if (
    status === 401 ||
    lower.includes("invalid_grant") ||
    lower.includes("unauthorized_client") ||
    lower.includes("token has been expired or revoked")
  ) {
    return new PersistenceError(
      "auth_revoked",
      `Ủy quyền Google Drive đã hết hạn hoặc bị thu hồi khi ${context}. Vui lòng kết nối lại tài khoản.`,
    );
  }

  if (
    status === 404 ||
    lower.includes("appnotauthorizedtofile") ||
    lower.includes("file not found")
  ) {
    return new PersistenceError(
      "remote_file_missing",
      `Không tìm thấy file ảnh gốc trên Google Drive khi ${context}.`,
    );
  }

  if (
    lower.includes("storagequotaexceeded") ||
    lower.includes("insufficient storage") ||
    status === 507
  ) {
    return new PersistenceError(
      "drive_storage_full",
      `Dung lượng Google Drive đã đầy khi ${context}.`,
    );
  }

  if (
    status === 429 ||
    lower.includes("ratelimitexceeded") ||
    lower.includes("userratelimitexceeded") ||
    lower.includes("dailylimitexceeded") ||
    lower.includes("quota exceeded")
  ) {
    return new PersistenceError(
      "rate_limited",
      `Google Drive đang giới hạn tần suất yêu cầu khi ${context}. Vui lòng thử lại sau.`,
    );
  }

  if (status >= 500 && status <= 599) {
    return new PersistenceError(
      "transient_network",
      `Dịch vụ Google Drive tạm thời lỗi (HTTP ${status}) khi ${context}.`,
    );
  }

  return new PersistenceError(
    "transient_network",
    `Yêu cầu Google Drive thất bại (HTTP ${status}) khi ${context}.`,
  );
}

/**
 * Wraps unknown errors into a `PersistenceError`.
 * Never attaches raw secrets or tokens to the returned error message.
 */
export function toPersistenceError(
  error: unknown,
  fallbackCode: PersistenceErrorCode,
  context: string,
): PersistenceError {
  if (error instanceof PersistenceError) return error;

  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";

  if (fallbackCode === "db_error") {
    const lower = message.toLowerCase();
    if (lower.includes("unique constraint failed")) {
      return new PersistenceError(
        "conflict",
        `Bản ghi đã tồn tại khi ${context}.`,
        { cause: error },
      );
    }
    if (lower.includes("foreign key constraint failed")) {
      return new PersistenceError(
        "validation_error",
        `Tham chiếu không hợp lệ (khóa ngoại) khi ${context}.`,
        { cause: error },
      );
    }
  }

  const safeDetail =
    fallbackCode === "db_error"
      ? `Lỗi cơ sở dữ liệu khi ${context}.`
      : `Lỗi khi ${context}.`;

  return new PersistenceError(fallbackCode, safeDetail, { cause: error });
}
