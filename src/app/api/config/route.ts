import { connection, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { describeAuthConfig, getConfiguredAccessToken } from "@/lib/apiAuth";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { getDefaultDb, resolveDatabasePath } from "@/lib/sqliteDb";

function confirmsSmokeTarget(request: Request): boolean {
  const proof = request.headers.get("x-photo-overlay-smoke-target");
  const expected = process.env.PHOTO_OVERLAY_SMOKE_DB_PATH;
  if (!proof || !expected || process.env.PHOTO_OVERLAY_DRIVE_MODE !== "fake" ||
      resolve(expected) !== resolve(resolveDatabasePath())) return false;
  try {
    const canonicalPath = realpathSync(expected);
    if (createHash("sha256").update(canonicalPath).digest("hex") !== proof) return false;
    const actual = getDefaultDb().prepare("PRAGMA database_list").all().find(({ name }) => name === "main")?.file;
    return typeof actual === "string" && realpathSync(actual) === canonicalPath;
  } catch {
    return false;
  }
}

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
  return NextResponse.json({ ...payload, ...(confirmsSmokeTarget(request) ? { smokeTargetConfirmed: true } : {}) }, {
    headers: { "Cache-Control": "no-store" },
  });
}
