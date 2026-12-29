/**
 * Domain types for FEAT-005 persistence (SQLite local + personal Google Drive).
 *
 * Persistent records never store Drive URLs (public or signed/transient).
 * Original image bytes live in Google Drive referenced by a stable `driveFileId`.
 * Rendered overlay images are generated on-demand and never persisted.
 */
import type { OverlayConfig } from "./overlay";

export type UploadState =
  | "pending"
  | "uploading"
  | "completed"
  | "failed"
  | "missing_remote";

export type PersistenceErrorCode =
  | "auth_required"
  | "auth_revoked"
  | "remote_file_missing"
  | "drive_storage_full"
  | "rate_limited"
  | "transient_network"
  | "db_error"
  | "config_error"
  | "validation_error"
  | "not_found"
  | "conflict"
  | "migration_verification_failed";

export interface OriginalPhoto {
  id: string;
  driveFileId: string | null;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  uploadState: UploadState;
  lastErrorCode: PersistenceErrorCode | null;
  lastErrorMessage: string | null;
  correlationKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface SavedAddress {
  id: string;
  streetLine: string;
  wardCode: string | null;
  wardName: string;
  provinceCode: string | null;
  provinceName: string;
  legacyRegionText: string | null;
  historicalNames: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface Composition {
  id: string;
  photoId: string;
  addressId: string;
  /** ISO-like timestamp string displayed on overlay line 0. */
  overlayTimestamp: string;
  /** Reuses the single source of truth overlay config from `src/types/overlay.ts`. */
  overlayConfig: OverlayConfig;
  createdAt: string;
  updatedAt: string;
}

/** Input shapes for repository CRUD operations. */
export interface CreateOriginalPhotoInput {
  id?: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  correlationKey: string;
  driveFileId?: string | null;
  uploadState?: UploadState;
  lastErrorCode?: PersistenceErrorCode | null;
  lastErrorMessage?: string | null;
}

export interface UpdateOriginalPhotoInput {
  driveFileId?: string | null;
  mimeType?: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  uploadState?: UploadState;
  lastErrorCode?: PersistenceErrorCode | null;
  lastErrorMessage?: string | null;
}

export interface CreateSavedAddressInput {
  id?: string;
  streetLine: string;
  wardCode?: string | null;
  wardName: string;
  provinceCode?: string | null;
  provinceName: string;
  legacyRegionText?: string | null;
  historicalNames?: string[] | null;
}

export interface UpdateSavedAddressInput {
  streetLine?: string;
  wardCode?: string | null;
  wardName?: string;
  provinceCode?: string | null;
  provinceName?: string;
  legacyRegionText?: string | null;
  historicalNames?: string[] | null;
}

export interface CreateCompositionInput {
  id?: string;
  photoId: string;
  addressId: string;
  overlayTimestamp: string;
  overlayConfig?: OverlayConfig;
}

export interface UpdateCompositionInput {
  photoId?: string;
  addressId?: string;
  overlayTimestamp?: string;
  overlayConfig?: OverlayConfig;
}

/** Mapping entry linking a migrated IndexedDB asset to a SQLite/Drive target. */
export interface MigrationAssetMap {
  assetId: string;
  photoId: string | null;
  driveFileId: string | null;
  kind: "image" | "excel";
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  uploadState: UploadState;
  correlationKey: string;
  lastErrorCode: PersistenceErrorCode | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MigrationVerifyIssue {
  category: "count" | "foreign_key" | "metadata" | "drive_readability" | "orphan";
  message: string;
  id?: string;
}

export interface MigrationVerifyResult {
  ok: boolean;
  counts: {
    source: { sessions: number; assets: number; edits: number; folders: number };
    sqlite: {
      sessions: number;
      assetMaps: number;
      edits: number;
      folders: number;
      photos: number;
    };
  };
  foreignKeyViolations: number;
  checkedDriveFiles: number;
  readableDriveFiles: number;
  orphanAssetMaps: number;
  metadataMismatches: number;
  issues: MigrationVerifyIssue[];
  /** Never cut over automatically; caller/operator decides after verifying `ok === true`. */
  cutoverReady: boolean;
  /** Verified SQLite revision required for cutover; null if verification failed. */
  targetRevision: string | null;
}

export interface MigrationRunSummary {
  sessionsImported: number;
  foldersImported: number;
  editsImported: number;
  assetsImported: number;
  assetsUploaded: number;
  assetsSkippedAlreadyUploaded: number;
  assetsFailed: Array<{ assetId: string; code: PersistenceErrorCode; message: string }>;
}
