import { connection, NextResponse } from "next/server";
import { describeAuthConfig, getConfiguredAccessToken } from "@/lib/apiAuth";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";

/**
 * Secret-free access probe for the browser gate and health checks.
 * Protected like every other `/api/*` route: returns 200 booleans only when the
 * token is valid, or when `PHOTO_OVERLAY_ACCESS_TOKEN` is unset.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const denied = authorizeApiRequest(request);
  if (denied) return denied;
  await connection();
  const payload = describeAuthConfig(
    request.headers.get("authorization"),
    getConfiguredAccessToken(),
  );
  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}
