import { connection, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { describeAuthConfig, getConfiguredAccessToken } from "@/lib/apiAuth";
import { authorizeApiRequest } from "@/lib/apiRouteAuth";
import { resolveDatabasePath } from "@/lib/databaseConfig";

function confirmsSmokeTarget(request: Request, dbPath: string, driveMode: string): boolean {
  const proof = request.headers.get("x-photo-overlay-smoke-target");
  const expected = process.env.PHOTO_OVERLAY_SMOKE_DB_PATH;
  if (!proof || !expected || driveMode !== "fake" || dbPath === ":memory:" ||
      resolve(expected) !== resolve(dbPath)) return false;
  try {
    return createHash("sha256").update(realpathSync(dbPath)).digest("hex") === proof;
  } catch {
    return false;
  }
}

/**
 * Secret-free access probe for the browser gate and health checks.
 * Protected like every other `/api/*` route: returns 200 only when the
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
  const dbPath = resolveDatabasePath();
  const driveMode = process.env.PHOTO_OVERLAY_DRIVE_MODE ?? "google";
  return NextResponse.json({ ...payload, dbPath, driveMode,
    ...(confirmsSmokeTarget(request, dbPath, driveMode) ? { smokeTargetConfirmed: true } : {}) }, {
    headers: { "Cache-Control": "no-store" },
  });
}
