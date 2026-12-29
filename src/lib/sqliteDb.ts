/**
 * Server-only SQLite persistence layer built on Node.js 24's built-in `node:sqlite`.
 *
 * No native npm dependency (such as `better-sqlite3`) is required on Node 24.
 * SQLite is the sole source of truth for structured metadata (`ADR-002`):
 * original photo references (never Drive URLs or bytes), saved addresses,
 * compositions, encrypted OAuth credentials, and migrated FEAT-003 session metadata.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDatabasePath } from "./databaseConfig";
import { PersistenceError, toPersistenceError } from "./persistenceErrors";

export { DB_PATH_ENV } from "./databaseConfig";
export const LATEST_SCHEMA_VERSION = 4;

function assertServerRuntime(): void {
  if (typeof window !== "undefined") {
    throw new PersistenceError(
      "config_error",
      "SQLite layer chỉ được phép chạy phía server.",
    );
  }
}

function runMigrations(db: DatabaseSync): void {
  const versionRow = db.prepare("PRAGMA user_version").get() as
    | { user_version?: number }
    | undefined;
  const currentVersion = Number(versionRow?.user_version ?? 0);

  if (currentVersion < 1) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS original_photos (
          id TEXT PRIMARY KEY,
          drive_file_id TEXT UNIQUE,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
          width INTEGER,
          height INTEGER,
          upload_state TEXT NOT NULL CHECK (upload_state IN ('pending', 'uploading', 'completed', 'failed', 'missing_remote')),
          last_error_code TEXT,
          last_error_message TEXT,
          correlation_key TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS saved_addresses (
          id TEXT PRIMARY KEY,
          street_line TEXT NOT NULL,
          ward_code TEXT,
          ward_name TEXT NOT NULL,
          province_code TEXT,
          province_name TEXT NOT NULL,
          legacy_region_text TEXT,
          historical_names_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS compositions (
          id TEXT PRIMARY KEY,
          photo_id TEXT NOT NULL REFERENCES original_photos(id) ON DELETE RESTRICT,
          address_id TEXT NOT NULL REFERENCES saved_addresses(id) ON DELETE RESTRICT,
          overlay_timestamp TEXT NOT NULL,
          overlay_config_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_compositions_address_ts
          ON compositions (address_id, overlay_timestamp DESC, id DESC);

        CREATE INDEX IF NOT EXISTS idx_compositions_photo_id
          ON compositions (photo_id);

        CREATE TABLE IF NOT EXISTS app_credentials (
          key TEXT PRIMARY KEY,
          encrypted_value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        -- Migration target tables matching src/types/session.ts (metadata-only; no Blobs).
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('queue', 'batch')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          image_count INTEGER NOT NULL CHECK (image_count >= 0),
          settings_json TEXT,
          excel_info_json TEXT,
          excel_asset_id TEXT
        );

        CREATE TABLE IF NOT EXISTS folders (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          folder_number INTEGER NOT NULL,
          label TEXT NOT NULL,
          address_lines_json TEXT NOT NULL,
          missing_address INTEGER NOT NULL CHECK (missing_address IN (0, 1)),
          PRIMARY KEY (session_id, folder_number)
        );

        CREATE TABLE IF NOT EXISTS edits (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL,
          item_order INTEGER NOT NULL,
          folder_number INTEGER,
          timestamp_value TEXT NOT NULL,
          address_lines_json TEXT NOT NULL,
          PRIMARY KEY (session_id, asset_id)
        );

        CREATE INDEX IF NOT EXISTS idx_edits_session_order
          ON edits (session_id, item_order ASC);

        -- Asset mapping for migration verification (bytes live in Drive, never SQLite).
        CREATE TABLE IF NOT EXISTS asset_mappings (
          asset_id TEXT PRIMARY KEY,
          photo_id TEXT REFERENCES original_photos(id) ON DELETE RESTRICT,
          drive_file_id TEXT,
          kind TEXT NOT NULL CHECK (kind IN ('image', 'excel')),
          file_name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
          width INTEGER NOT NULL CHECK (width >= 0),
          height INTEGER NOT NULL CHECK (height >= 0),
          upload_state TEXT NOT NULL CHECK (upload_state IN ('pending', 'uploading', 'completed', 'failed', 'missing_remote')),
          correlation_key TEXT NOT NULL UNIQUE,
          last_error_code TEXT,
          last_error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );

        INSERT OR REPLACE INTO schema_migrations (version, applied_at)
        VALUES (1, '${new Date().toISOString()}');

        PRAGMA user_version = 1;
      `);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw toPersistenceError(error, "db_error", "khởi tạo schema SQLite v1");
    }
  }

  if (currentVersion < 2) {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS cleanup_jobs (
          drive_file_id TEXT PRIMARY KEY,
          asset_id TEXT NOT NULL,
          correlation_key TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'completed')),
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_cleanup_jobs_pending
          ON cleanup_jobs (status, correlation_key);
        PRAGMA user_version = 2;
      `);
      db.prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, ?)")
        .run(new Date().toISOString());
    });
  }

  if (currentVersion < 3) {
    withTransaction(db, () => {
      db.exec(`
        ALTER TABLE asset_mappings ADD COLUMN content_key TEXT;
        CREATE INDEX idx_asset_mappings_content ON asset_mappings (content_key);
        CREATE INDEX idx_asset_mappings_drive ON asset_mappings (drive_file_id);
        PRAGMA user_version = 3;
      `);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (3, ?)").run(new Date().toISOString());
    });
  }

  if (currentVersion < 4) {
    withTransaction(db, () => {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN pre_edit_updated_at TEXT;
        CREATE TABLE session_backend_children (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('folder', 'edit')),
          child_id TEXT NOT NULL,
          PRIMARY KEY (session_id, kind, child_id)
        );
        PRAGMA user_version = 4;
      `);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (4, ?)").run(new Date().toISOString());
    });
  }
}

/**
 * Opens a SQLite database at `dbPath` (or `:memory:`), enables foreign keys
 * and WAL mode (for file-backed DBs), and runs idempotent versioned migrations.
 */
export function openDatabase(dbPath: string): DatabaseSync {
  assertServerRuntime();
  try {
    if (dbPath !== ":memory:") {
      const parentDir = path.dirname(path.resolve(dbPath));
      mkdirSync(parentDir, { recursive: true });
    }

    const db = new DatabaseSync(dbPath, {
      enableForeignKeyConstraints: true,
    });
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    if (dbPath !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL;");
    }

    runMigrations(db);
    return db;
  } catch (error) {
    throw toPersistenceError(error, "db_error", "mở cơ sở dữ liệu SQLite");
  }
}

type GlobalDbCache = {
  __photoOverlaySqlite?: {
    path: string;
    db: DatabaseSync;
  };
};

/**
 * Returns the process-wide SQLite connection for the configured path.
 * Recreates the handle if `PHOTO_OVERLAY_DB_PATH` changed (useful in tests).
 */
export function getDefaultDb(): DatabaseSync {
  assertServerRuntime();
  const targetPath = resolveDatabasePath();
  const cache = globalThis as unknown as GlobalDbCache;

  if (cache.__photoOverlaySqlite && cache.__photoOverlaySqlite.path === targetPath) {
    return cache.__photoOverlaySqlite.db;
  }

  if (cache.__photoOverlaySqlite) {
    try {
      cache.__photoOverlaySqlite.db.close();
    } catch {
      // Ignore close error when rotating handle.
    }
  }

  const db = openDatabase(targetPath);
  cache.__photoOverlaySqlite = { path: targetPath, db };
  return db;
}

export function closeDefaultDb(): void {
  const cache = globalThis as unknown as GlobalDbCache;
  if (cache.__photoOverlaySqlite) {
    try {
      cache.__photoOverlaySqlite.db.close();
    } finally {
      cache.__photoOverlaySqlite = undefined;
    }
  }
}

/** Prevent re-linking bytes while a durable cleanup job may be deleting them. */
export function assertNoPendingDriveCleanup(db: DatabaseSync, key: string, assetId?: string): void {
  if (db.prepare("SELECT 1 FROM cleanup_jobs WHERE status = 'pending' AND (correlation_key = ? OR asset_id = ?)")
    .get(key, assetId ?? null)) {
    throw new PersistenceError("conflict", "Tệp đang được dọn khỏi Drive. Hãy thử lại sau.");
  }
}

/** Runs `work` inside an IMMEDIATE SQLite transaction. */
export function withTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Preserve original error.
    }
    throw error;
  }
}
