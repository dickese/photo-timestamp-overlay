/**
 * Shared owner access-token boundary for all Next.js `/api/*` routes.
 *
 * The token is supplied at runtime by the server-only
 * `PHOTO_OVERLAY_ACCESS_TOKEN` environment variable. Comparisons use SHA-256
 * digests + `timingSafeEqual` so neither token length nor content leaks through
 * timing. Error payloads never include the expected token or header contents.
 *
 * Kept free of Next.js imports so the route guard, server components and unit
 * tests share the exact same decision logic. Every `/api/*` path - including
 * `/api/config` - requires the token whenever it is configured.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const ACCESS_TOKEN_ENV = "PHOTO_OVERLAY_ACCESS_TOKEN";
export const AUTH_REQUIRED_CODE = "auth_required";
export const AUTH_REQUIRED_MESSAGE =
  "Cần mã truy cập chủ sở hữu hợp lệ (Authorization: Bearer).";

export function getConfiguredAccessToken(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = env[ACCESS_TOKEN_ENV];
  if (typeof raw !== "string") return null;
  const token = raw.trim();
  return token.length > 0 ? token : null;
}

export function isAuthRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return getConfiguredAccessToken(env) !== null;
}

export function extractBearerToken(
  header: string | null | undefined,
): string | null {
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  if (trimmed.length <= 7) return null;
  if (trimmed.slice(0, 7).toLowerCase() !== "bearer ") return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time token comparison (hashes equalize length before comparison). */
export function tokensEqual(provided: string, expected: string): boolean {
  return timingSafeEqual(sha256(provided), sha256(expected));
}

export type ApiAuthDecision =
  | { allowed: true }
  | { allowed: false; code: typeof AUTH_REQUIRED_CODE; message: string };

export interface ApiAuthInput {
  authorization: string | null;
  accessToken: string | null;
}

export function evaluateApiAuth({
  authorization,
  accessToken,
}: ApiAuthInput): ApiAuthDecision {
  const expected = accessToken?.trim() ? accessToken.trim() : null;
  if (expected === null) {
    return { allowed: true };
  }
  const provided = extractBearerToken(authorization);
  if (provided !== null && tokensEqual(provided, expected)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    code: AUTH_REQUIRED_CODE,
    message: AUTH_REQUIRED_MESSAGE,
  };
}

export interface AuthConfigPayload {
  authRequired: boolean;
  authenticated: boolean;
}

/** Safe payload for the guarded `/api/config` probe (booleans only). */
export function describeAuthConfig(
  authorization: string | null,
  accessToken: string | null,
): AuthConfigPayload {
  const expected = accessToken?.trim() ? accessToken.trim() : null;
  if (expected === null) {
    return { authRequired: false, authenticated: true };
  }
  const provided = extractBearerToken(authorization);
  return {
    authRequired: true,
    authenticated: provided !== null && tokensEqual(provided, expected),
  };
}
