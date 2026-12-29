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
