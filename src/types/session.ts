/**
 * Local-first editing session records (FEAT-003).
 *
 * Three separated domains linked by stable IDs:
 * - SessionRecord: lightweight summary + configuration (no image bytes).
 * - AssetRecord: one original Blob persisted once (image or Excel file).
 * - EditRecord / FolderRecord: per-image / per-folder metadata only.
 *
 * Transient browser resources (object URLs, decoded images, canvases) are
 * never part of these records.
 */

export type SessionKind = "queue" | "batch";
export const MAX_QUEUE_SIZE = 20;

export interface CreateSessionInput {
  kind: SessionKind;
  name: string;
  settings?: Record<string, unknown> | null;
  excelInfo?: Record<string, unknown> | null;
  excelAssetId?: string | null;
}

export type SessionPatch = Partial<Pick<SessionRecord,
  "name" | "imageCount" | "settings" | "excelInfo" | "excelAssetId"
>>;

export type AssetMetadata = Omit<AssetRecord, "blob">;

export interface SessionRecord {
  id: string;
  name: string;
  kind: SessionKind;
  createdAt: string;
  updatedAt: string;
  imageCount: number;
  /** Batch configuration (schedule settings); opaque JSON-safe shape. */
  settings?: Record<string, unknown> | null;
  /** Extracted Excel metadata (sheet, row counts, duplicates); no file bytes. */
  excelInfo?: Record<string, unknown> | null;
  /** Asset id of the saved Excel file, when the batch session keeps one. */
  excelAssetId?: string | null;
}

/** Lightweight listing shape: everything needed to render Recent Sessions. */
export type SessionSummary = Omit<SessionRecord, "settings" | "excelInfo">;

export type AssetKind = "image" | "excel";

export interface AssetRecord {
  assetId: string;
  blob: Blob;
  mimeType: string;
  fileName: string;
  size: number;
  /** Decoded dimensions captured once at import; 0 for non-image assets. */
  width: number;
  height: number;
  kind: AssetKind;
  createdAt: string;
}

export type SessionAddressLines = [string, string, string];

export interface EditRecord {
  sessionId: string;
  assetId: string;
  /** Position within the session (queue) or within its folder (batch). */
  order: number;
  /** Folder number for batch sessions; null for queue sessions. */
  folderNumber: number | null;
  /** Vietnam wall-clock `YYYY-MM-DDTHH:mm:ss`; empty means no timestamp line. */
  timestampValue: string;
  addressLines: SessionAddressLines;
}

export interface FolderRecord {
  sessionId: string;
  folderNumber: number;
  label: string;
  addressLines: SessionAddressLines;
  /** True when Excel had no row for this folder number. */
  missingAddress: boolean;
}
