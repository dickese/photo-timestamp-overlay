import type { DatabaseSync } from "node:sqlite";
import { MAX_QUEUE_SIZE, type AssetKind, type SessionKind, type SessionPatch } from "../types/session";
import { MAX_BATCH_IMAGES } from "./batchFiles";
import { PersistenceError } from "./persistenceErrors";

export function requireSessionInput(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PersistenceError("validation_error", message);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAddressLines(value: unknown): boolean {
  return Array.isArray(value) && value.length === 3 && value.every((line) => typeof line === "string");
}

export function isNonnegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function validSessionPatch(body: Record<string, unknown>): boolean {
  return (body.name === undefined || typeof body.name === "string") &&
    (body.imageCount === undefined || isNonnegativeInt(body.imageCount)) &&
    (body.settings == null || isRecord(body.settings)) && (body.excelInfo == null || isRecord(body.excelInfo)) &&
    (body.excelAssetId == null || typeof body.excelAssetId === "string");
}

const BATCH_SETTING_KEYS = [
  "startValue", "intraMinSeconds", "intraMaxSeconds", "interMinSeconds", "interMaxSeconds",
  "morningStart", "morningEnd", "afternoonStart", "afternoonEnd",
] as const;

/** Validate the fields used by the current editor while allowing older imports separately. */
export function validSessionWrite(body: Record<string, unknown>): body is Record<string, unknown> & SessionPatch {
  if (!validSessionPatch(body)) return false;

  const { settings, excelInfo, excelAssetId } = body;
  if (isRecord(settings) && !BATCH_SETTING_KEYS.every((key) =>
    !(key in settings) || typeof settings[key] === "string")) return false;
  if (isRecord(excelInfo)) {
    for (const key of ["fileName", "sheetName"]) {
      if (key in excelInfo && typeof excelInfo[key] !== "string") return false;
    }
    for (const key of ["headerRowNumber", "rowCount"]) {
      if (key in excelInfo && !isNonnegativeInt(excelInfo[key])) return false;
    }
    if ("duplicateStt" in excelInfo &&
      !(Array.isArray(excelInfo.duplicateStt) && excelInfo.duplicateStt.every(isNonnegativeInt))) return false;
  }
  return typeof excelAssetId !== "string" || excelAssetId.trim().length > 0;
}

export function requireCompletedSessionAsset(db: DatabaseSync, assetId: string, kind: AssetKind): void {
  const asset = db.prepare("SELECT kind, upload_state, drive_file_id FROM asset_mappings WHERE asset_id = ?").get(assetId);
  if (!asset) throw new PersistenceError("not_found", "Không tìm thấy tệp của phiên.");
  requireSessionInput(asset.kind === kind, "Loại tệp không phù hợp với metadata phiên.");
  requireSessionInput(asset.upload_state === "completed" && typeof asset.drive_file_id === "string" &&
    asset.drive_file_id.trim().length > 0, "Tệp phiên chưa được tải lên hoàn tất.");
}

export function requireSessionImageCount(kind: SessionKind, imageCount: number): void {
  const limit = kind === "queue" ? MAX_QUEUE_SIZE : MAX_BATCH_IMAGES;
  requireSessionInput(imageCount <= limit, `Phiên chỉ chứa tối đa ${limit} ảnh.`);
}
