/**
 * Route-handler guard for the shared owner access-token boundary.
 *
 * Called at the very top of every `/api/*` Route Handler (including
 * `/api/config`): returns a typed `401 auth_required` `NextResponse` when the
 * request lacks a valid `Authorization: Bearer <PHOTO_OVERLAY_ACCESS_TOKEN>`,
 * or `null` when the handler may proceed.
 *
 * Deliberately NOT implemented as a Next.js `proxy.ts`: when a proxy runs,
 * Next.js buffers/clones request bodies and truncates anything above
 * `experimental.proxyClientMaxBodySize` (10MB default), which would corrupt
 * large photo uploads and legacy migration multipart bodies.
 */
import { NextResponse } from "next/server";
import {
  evaluateApiAuth,
  getConfiguredAccessToken,
} from "./apiAuth";

export function authorizeApiRequest(request: Request): NextResponse | null {
  const decision = evaluateApiAuth({
    authorization: request.headers.get("authorization"),
    accessToken: getConfiguredAccessToken(),
  });
  if (decision.allowed) return null;
  return NextResponse.json(
    { error: { code: decision.code, message: decision.message } },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}
