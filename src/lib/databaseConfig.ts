import path from "node:path";

export const DB_PATH_ENV = "PHOTO_OVERLAY_DB_PATH";

/** Configuration only: safe for probes before opening or migrating SQLite. */
export function resolveDatabasePath(): string {
  return process.env[DB_PATH_ENV]?.trim() || path.join(process.cwd(), "data", "photo-overlay.sqlite");
}
