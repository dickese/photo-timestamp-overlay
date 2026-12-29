/**
 * Server-only SQLite repository boundary for FEAT-005.
 *
 * Manages OriginalPhoto, SavedAddress, Composition, encrypted OAuth credentials,
 * and idempotent Drive upload/reconciliation. Never stores Drive URLs or rendered
 * image bytes.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_OVERLAY_CONFIG, type OverlayConfig } from "../types/overlay";
import type {
  Composition,
  CreateCompositionInput,
  CreateOriginalPhotoInput,
  CreateSavedAddressInput,
  OriginalPhoto,
  PersistenceErrorCode,
  SavedAddress,
  UpdateCompositionInput,
  UpdateOriginalPhotoInput,
  UpdateSavedAddressInput,
  UploadState,
} from "../types/persistence";
import {
  type DriveAdapter,
  FakeDriveAdapter,
  GoogleDriveAdapter,
} from "./driveAdapter";
import {
  isPersistenceError,
  PersistenceError,
  toPersistenceError,
} from "./persistenceErrors";
import { assertNoPendingDriveCleanup, getDefaultDb } from "./sqliteDb";
import { decryptSecret, encryptSecret } from "./tokenCrypto";

const REFRESH_TOKEN_CREDENTIAL_KEY = "google_oauth_refresh_token";

interface PhotoRow {
  id: string;
  drive_file_id: string | null;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  upload_state: UploadState;
  last_error_code: PersistenceErrorCode | null;
  last_error_message: string | null;
  correlation_key: string;
  created_at: string;
  updated_at: string;
}

interface AddressRow {
  id: string;
  street_line: string;
  ward_code: string | null;
  ward_name: string;
  province_code: string | null;
  province_name: string;
  legacy_region_text: string | null;
  historical_names_json: string | null;
  created_at: string;
  updated_at: string;
}

interface CompositionRow {
  id: string;
  photo_id: string;
  address_id: string;
  overlay_timestamp: string;
  overlay_config_json: string;
  created_at: string;
  updated_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function mapPhoto(row: PhotoRow): OriginalPhoto {
  return {
    id: row.id,
    driveFileId: row.drive_file_id,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    width: row.width === null ? null : Number(row.width),
    height: row.height === null ? null : Number(row.height),
    uploadState: row.upload_state,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    correlationKey: row.correlation_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAddress(row: AddressRow): SavedAddress {
  let historicalNames: string[] | null = null;
  if (row.historical_names_json) {
    try {
      const parsed = JSON.parse(row.historical_names_json);
      if (Array.isArray(parsed)) {
        historicalNames = parsed.map(String);
      }
    } catch {
      historicalNames = null;
    }
  }
  return {
    id: row.id,
    streetLine: row.street_line,
    wardCode: row.ward_code,
    wardName: row.ward_name,
    provinceCode: row.province_code,
    provinceName: row.province_name,
    legacyRegionText: row.legacy_region_text,
    historicalNames,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapComposition(row: CompositionRow): Composition {
  let overlayConfig: OverlayConfig;
  try {
    overlayConfig = JSON.parse(row.overlay_config_json) as OverlayConfig;
  } catch (error) {
    throw toPersistenceError(error, "db_error", "đọc cấu hình overlay của composition");
  }
  return {
    id: row.id,
    photoId: row.photo_id,
    addressId: row.address_id,
    overlayTimestamp: row.overlay_timestamp,
    overlayConfig,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PersistenceError(
      "validation_error",
      `Trường '${field}' không được để trống.`,
    );
  }
  return value.trim();
}

function assertPositiveOrZeroInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new PersistenceError(
      "validation_error",
      `Trường '${field}' phải là số nguyên không âm.`,
    );
  }
  return value;
}

export class PersistenceRepository {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    // SQLite's built-in lower()/LIKE only fold ASCII case.
    db.function("address_fold", { deterministic: true }, (value) =>
      typeof value === "string" ? value.normalize("NFC").toLowerCase() : "");
  }

  // ---- OriginalPhoto ----

  createOriginalPhoto(input: CreateOriginalPhotoInput): OriginalPhoto {
    const id = input.id?.trim() || randomUUID();
    const mimeType = assertNonEmptyString(input.mimeType, "mimeType");
    const sizeBytes = assertPositiveOrZeroInt(input.sizeBytes, "sizeBytes");
    const correlationKey = assertNonEmptyString(
      input.correlationKey,
      "correlationKey",
    );
    const width =
      input.width === undefined || input.width === null
        ? null
        : assertPositiveOrZeroInt(input.width, "width");
    const height =
      input.height === undefined || input.height === null
        ? null
        : assertPositiveOrZeroInt(input.height, "height");
    const uploadState: UploadState = input.uploadState ?? "pending";
    const ts = nowIso();

    try {
      this.db
        .prepare(
          `INSERT INTO original_photos (
            id, drive_file_id, mime_type, size_bytes, width, height,
            upload_state, last_error_code, last_error_message,
            correlation_key, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.driveFileId ?? null,
          mimeType,
          sizeBytes,
          width,
          height,
          uploadState,
          input.lastErrorCode ?? null,
          input.lastErrorMessage ?? null,
          correlationKey,
          ts,
          ts,
        );
      const created = this.getOriginalPhotoById(id);
      if (!created) {
        throw new PersistenceError(
          "db_error",
          "Không đọc lại được bản ghi ảnh gốc sau khi tạo.",
        );
      }
      return created;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "tạo bản ghi ảnh gốc");
    }
  }

  /**
   * Idempotent lookup-or-create keyed by `correlationKey`.
   * Guarantees duplicate retry requests converge on the same SQLite row.
   */
  getOrCreateOriginalPhoto(input: CreateOriginalPhotoInput): {
    photo: OriginalPhoto;
    created: boolean;
  } {
    const correlationKey = assertNonEmptyString(
      input.correlationKey,
      "correlationKey",
    );
    const existing = this.getOriginalPhotoByCorrelationKey(correlationKey);
    if (existing) {
      return { photo: existing, created: false };
    }
    return { photo: this.createOriginalPhoto(input), created: true };
  }

  getOriginalPhotoById(id: string): OriginalPhoto | null {
    try {
      const row = this.db
        .prepare("SELECT * FROM original_photos WHERE id = ?")
        .get(id) as unknown as PhotoRow | undefined;
      return row ? mapPhoto(row) : null;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "đọc bản ghi ảnh gốc");
    }
  }

  getOriginalPhotoByCorrelationKey(correlationKey: string): OriginalPhoto | null {
    try {
      const row = this.db
        .prepare("SELECT * FROM original_photos WHERE correlation_key = ?")
        .get(correlationKey) as unknown as PhotoRow | undefined;
      return row ? mapPhoto(row) : null;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "tìm ảnh gốc theo correlationKey");
    }
  }

  listOriginalPhotos(limit = 100): OriginalPhoto[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    try {
      const rows = this.db
        .prepare(
          "SELECT * FROM original_photos ORDER BY created_at DESC, id DESC LIMIT ?",
        )
        .all(safeLimit) as unknown as PhotoRow[];
      return rows.map(mapPhoto);
    } catch (error) {
      throw toPersistenceError(error, "db_error", "liệt kê ảnh gốc");
    }
  }

  updateOriginalPhoto(
    id: string,
    patch: UpdateOriginalPhotoInput,
  ): OriginalPhoto {
    const existing = this.getOriginalPhotoById(id);
    if (!existing) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy ảnh gốc với id='${id}'.`,
      );
    }

    const mimeType =
      patch.mimeType !== undefined
        ? assertNonEmptyString(patch.mimeType, "mimeType")
        : existing.mimeType;
    const sizeBytes =
      patch.sizeBytes !== undefined
        ? assertPositiveOrZeroInt(patch.sizeBytes, "sizeBytes")
        : existing.sizeBytes;
    const width =
      patch.width === undefined
        ? existing.width
        : patch.width === null
          ? null
          : assertPositiveOrZeroInt(patch.width, "width");
    const height =
      patch.height === undefined
        ? existing.height
        : patch.height === null
          ? null
          : assertPositiveOrZeroInt(patch.height, "height");
    const driveFileId =
      patch.driveFileId !== undefined ? patch.driveFileId : existing.driveFileId;
    const uploadState = patch.uploadState ?? existing.uploadState;
    const lastErrorCode =
      patch.lastErrorCode !== undefined
        ? patch.lastErrorCode
        : existing.lastErrorCode;
    const lastErrorMessage =
      patch.lastErrorMessage !== undefined
        ? patch.lastErrorMessage
        : existing.lastErrorMessage;
    const updatedAt = nowIso();

    try {
      this.db
        .prepare(
          `UPDATE original_photos
           SET drive_file_id = ?, mime_type = ?, size_bytes = ?, width = ?, height = ?,
               upload_state = ?, last_error_code = ?, last_error_message = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          driveFileId,
          mimeType,
          sizeBytes,
          width,
          height,
          uploadState,
          lastErrorCode,
          lastErrorMessage,
          updatedAt,
          id,
        );
      return this.getOriginalPhotoById(id)!;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "cập nhật bản ghi ảnh gốc");
    }
  }

  /**
   * Idempotent original photo upload pipeline:
   * 1. Record/reuse `original_photos` row by `correlationKey`.
   * 2. If already `completed` with a `driveFileId`, return immediately (no re-upload).
   * 3. Reconcile via `drive.findByCorrelationKey` before creating a new Drive file.
   * 4. Only mark `completed` after both Drive confirms `driveFileId` and SQLite persists it.
   * 5. Record typed failure codes/messages on error so subsequent retries recover cleanly.
   */
  async uploadOriginalPhotoIdempotent(
    input: OriginalPhotoUpload,
    drive: DriveAdapter,
  ): Promise<OriginalPhotoUploadResult> {
    let uploads = uploadState.photoOverlayPhotoUploads?.get(this.db);
    if (!uploads) {
      uploads = new Map();
      (uploadState.photoOverlayPhotoUploads ??= new WeakMap()).set(this.db, uploads);
    }
    const key = input.correlationKey.trim();
    const current = uploads.get(key);
    if (current) return { photo: (await current).photo, uploaded: false };
    const upload = this.uploadPhoto(input, drive);
    uploads.set(key, upload);
    try {
      return await upload;
    } finally {
      uploads.delete(key);
    }
  }

  private async uploadPhoto(
    input: OriginalPhotoUpload,
    drive: DriveAdapter,
  ): Promise<OriginalPhotoUploadResult> {
    assertNoPendingDriveCleanup(this.db, input.correlationKey.trim());
    const { photo: initial } = this.getOrCreateOriginalPhoto({
      id: input.id,
      mimeType: input.mimeType,
      sizeBytes: input.bytes.byteLength,
      width: input.width ?? null,
      height: input.height ?? null,
      correlationKey: input.correlationKey,
      uploadState: "pending",
    });

    if (initial.uploadState === "completed" && initial.driveFileId) {
      return { photo: initial, uploaded: false };
    }

    // If a previous attempt already captured driveFileId before crashing, finalize it.
    if (initial.driveFileId && initial.uploadState !== "missing_remote") {
      const completed = this.updateOriginalPhoto(initial.id, {
        uploadState: "completed",
        lastErrorCode: null,
        lastErrorMessage: null,
      });
      return { photo: completed, uploaded: false };
    }

    this.updateOriginalPhoto(initial.id, {
      uploadState: "uploading",
      lastErrorCode: null,
      lastErrorMessage: null,
    });

    try {
      if (drive.findByCorrelationKey) {
        const remoteExisting = await drive.findByCorrelationKey(
          initial.correlationKey,
        );
        if (remoteExisting) {
          const completed = this.updateOriginalPhoto(initial.id, {
            driveFileId: remoteExisting.driveFileId,
            uploadState: "completed",
            lastErrorCode: null,
            lastErrorMessage: null,
          });
          return { photo: completed, uploaded: false };
        }
      }

      const result = await drive.uploadOriginal({
        bytes: input.bytes,
        mimeType: input.mimeType,
        fileName: input.fileName,
        correlationKey: initial.correlationKey,
      });

      const completed = this.updateOriginalPhoto(initial.id, {
        driveFileId: result.driveFileId,
        uploadState: "completed",
        lastErrorCode: null,
        lastErrorMessage: null,
      });
      return { photo: completed, uploaded: true };
    } catch (error) {
      const typed = isPersistenceError(error)
        ? error
        : toPersistenceError(error, "transient_network", "tải ảnh gốc lên Drive");

      this.updateOriginalPhoto(initial.id, {
        uploadState:
          typed.code === "remote_file_missing" ? "missing_remote" : "failed",
        lastErrorCode: typed.code,
        lastErrorMessage: typed.message,
      });
      throw typed;
    }
  }

  /** Counts all references to an original photo across compositions (and migration asset maps). */
  countPhotoReferences(photoId: string): number {
    try {
      const compRow = this.db
        .prepare("SELECT COUNT(*) as count FROM compositions WHERE photo_id = ?")
        .get(photoId) as { count: number };
      const mapRow = this.db
        .prepare("SELECT COUNT(*) as count FROM asset_mappings WHERE photo_id = ?")
        .get(photoId) as { count: number };
      return Number(compRow.count) + Number(mapRow.count);
    } catch (error) {
      throw toPersistenceError(error, "db_error", "đếm tham chiếu ảnh gốc");
    }
  }

  // ---- SavedAddress ----

  createSavedAddress(input: CreateSavedAddressInput): SavedAddress {
    const id = input.id?.trim() || randomUUID();
    const streetLine = assertNonEmptyString(input.streetLine, "streetLine");
    const wardName = assertNonEmptyString(input.wardName, "wardName");
    const provinceName = assertNonEmptyString(input.provinceName, "provinceName");
    const wardCode = input.wardCode?.trim() || null;
    const provinceCode = input.provinceCode?.trim() || null;
    const legacyRegionText = input.legacyRegionText?.trim() || null;
    const historicalNamesJson =
      input.historicalNames && input.historicalNames.length > 0
        ? JSON.stringify(input.historicalNames)
        : null;
    const ts = nowIso();

    try {
      this.db
        .prepare(
          `INSERT INTO saved_addresses (
            id, street_line, ward_code, ward_name, province_code, province_name,
            legacy_region_text, historical_names_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          streetLine,
          wardCode,
          wardName,
          provinceCode,
          provinceName,
          legacyRegionText,
          historicalNamesJson,
          ts,
          ts,
        );
      return this.getSavedAddressById(id)!;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "tạo địa chỉ đã lưu");
    }
  }

  getSavedAddressById(id: string): SavedAddress | null {
    try {
      const row = this.db
        .prepare("SELECT * FROM saved_addresses WHERE id = ?")
        .get(id) as unknown as AddressRow | undefined;
      return row ? mapAddress(row) : null;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "đọc địa chỉ đã lưu");
    }
  }

  listSavedAddresses(query?: {
    search?: string;
    provinceCode?: string;
    wardCode?: string;
    limit?: number;
  }): SavedAddress[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    const search = query?.search?.trim();
    let projection = "*";
    let order = "updated_at DESC, id DESC";

    if (search) {
      const fields = ["street_line", "ward_name", "province_name"].map((field) => `address_fold(${field})`);
      const exact = fields.map((field) => `${field} = needle.text`).join(" OR ");
      const matches = fields.map((field) => `(instr(${field}, needle.text) > 0)`).join(" + ");
      projection = `saved_addresses.*, (${exact}) AS exact_match, (${matches}) AS match_count`;
      conditions.push(`(match_count > 0 OR instr(address_fold(legacy_region_text), needle.text) > 0
        OR instr(address_fold(historical_names_json), needle.text) > 0)`);
      params.push(search);
      order = "exact_match DESC, match_count DESC, updated_at DESC, id ASC";
    }

    if (query?.provinceCode?.trim()) {
      conditions.push("province_code = ?");
      params.push(query.provinceCode.trim());
    }
    if (query?.wardCode?.trim()) {
      conditions.push("ward_code = ?");
      params.push(query.wardCode.trim());
    }
    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const safeLimit = Math.max(1, Math.min(500, Math.floor(query?.limit ?? 100)));
    params.push(safeLimit);

    try {
      const rows = this.db
        .prepare(
          `SELECT ${projection} FROM saved_addresses
           ${search ? "CROSS JOIN (SELECT address_fold(?) AS text) AS needle" : ""}
           ${whereClause} ORDER BY ${order} LIMIT ?`,
        )
        .all(...params) as unknown as AddressRow[];
      return rows.map(mapAddress);
    } catch (error) {
      throw toPersistenceError(error, "db_error", "tìm kiếm địa chỉ đã lưu");
    }
  }

  updateSavedAddress(
    id: string,
    patch: UpdateSavedAddressInput,
  ): SavedAddress {
    const existing = this.getSavedAddressById(id);
    if (!existing) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy địa chỉ với id='${id}'.`,
      );
    }

    const streetLine =
      patch.streetLine !== undefined
        ? assertNonEmptyString(patch.streetLine, "streetLine")
        : existing.streetLine;
    const wardName =
      patch.wardName !== undefined
        ? assertNonEmptyString(patch.wardName, "wardName")
        : existing.wardName;
    const provinceName =
      patch.provinceName !== undefined
        ? assertNonEmptyString(patch.provinceName, "provinceName")
        : existing.provinceName;
    const wardCode =
      patch.wardCode === undefined ? existing.wardCode : patch.wardCode?.trim() || null;
    const provinceCode =
      patch.provinceCode === undefined
        ? existing.provinceCode
        : patch.provinceCode?.trim() || null;
    const legacyRegionText =
      patch.legacyRegionText === undefined
        ? existing.legacyRegionText
        : patch.legacyRegionText?.trim() || null;
    const historicalNames =
      patch.historicalNames === undefined
        ? existing.historicalNames
        : patch.historicalNames;
    const historicalNamesJson =
      historicalNames && historicalNames.length > 0
        ? JSON.stringify(historicalNames)
        : null;
    const updatedAt = nowIso();

    try {
      this.db
        .prepare(
          `UPDATE saved_addresses
           SET street_line = ?, ward_code = ?, ward_name = ?, province_code = ?, province_name = ?,
               legacy_region_text = ?, historical_names_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          streetLine,
          wardCode,
          wardName,
          provinceCode,
          provinceName,
          legacyRegionText,
          historicalNamesJson,
          updatedAt,
          id,
        );
      return this.getSavedAddressById(id)!;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "cập nhật địa chỉ đã lưu");
    }
  }

  // ---- Composition ----

  createComposition(input: CreateCompositionInput, { blankTimestamp = false } = {}): Composition {
    const id = input.id?.trim() || randomUUID();
    const photoId = assertNonEmptyString(input.photoId, "photoId");
    const addressId = assertNonEmptyString(input.addressId, "addressId");
    const overlayTimestamp = blankTimestamp ? "" : assertNonEmptyString(
      input.overlayTimestamp,
      "overlayTimestamp",
    );
    const overlayConfig: OverlayConfig =
      input.overlayConfig ?? { ...DEFAULT_OVERLAY_CONFIG };
    const ts = nowIso();

    try {
      this.db
        .prepare(
          `INSERT INTO compositions (
            id, photo_id, address_id, overlay_timestamp, overlay_config_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          photoId,
          addressId,
          overlayTimestamp,
          JSON.stringify(overlayConfig),
          ts,
          ts,
        );
      return this.getCompositionById(id)!;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "tạo composition");
    }
  }

  getCompositionById(id: string): Composition | null {
    try {
      const row = this.db
        .prepare("SELECT * FROM compositions WHERE id = ?")
        .get(id) as unknown as CompositionRow | undefined;
      return row ? mapComposition(row) : null;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "đọc composition");
    }
  }

  listCompositions(limit = 100): Composition[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    try {
      const rows = this.db
        .prepare(
          "SELECT * FROM compositions ORDER BY overlay_timestamp DESC, id DESC LIMIT ?",
        )
        .all(safeLimit) as unknown as CompositionRow[];
      return rows.map(mapComposition);
    } catch (error) {
      throw toPersistenceError(error, "db_error", "liệt kê compositions");
    }
  }

  /**
   * Metadata-only update: replaces the current composition record in SQLite.
   * Never touches Drive bytes or creates version-history records.
   */
  updateComposition(id: string, patch: UpdateCompositionInput): Composition {
    const existing = this.getCompositionById(id);
    if (!existing) {
      throw new PersistenceError(
        "not_found",
        `Không tìm thấy composition với id='${id}'.`,
      );
    }

    const photoId =
      patch.photoId !== undefined
        ? assertNonEmptyString(patch.photoId, "photoId")
        : existing.photoId;
    const addressId =
      patch.addressId !== undefined
        ? assertNonEmptyString(patch.addressId, "addressId")
        : existing.addressId;
    const overlayTimestamp =
      patch.overlayTimestamp !== undefined
        ? assertNonEmptyString(patch.overlayTimestamp, "overlayTimestamp")
        : existing.overlayTimestamp;
    const overlayConfig = patch.overlayConfig ?? existing.overlayConfig;
    const updatedAt = nowIso();

    try {
      this.db
        .prepare(
          `UPDATE compositions
           SET photo_id = ?, address_id = ?, overlay_timestamp = ?, overlay_config_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          photoId,
          addressId,
          overlayTimestamp,
          JSON.stringify(overlayConfig),
          updatedAt,
          id,
        );
      return this.getCompositionById(id)!;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "cập nhật composition");
    }
  }

  /**
   * Uses `idx_compositions_address_ts (address_id, overlay_timestamp DESC, id DESC)`.
   * Pass `limit = 3` for the recent-3 view; omit or pass larger limit for view-more.
   */
  compositionsByAddress(addressId: string, limit?: number): Composition[] {
    return this.readAddressCompositions(addressId, limit === undefined ? -1 : Math.max(1, Math.min(500, Math.floor(limit))));
  }

  pageCompositionsByAddress(addressId: string, limit: number, cursor?: [string, string]) {
    const rows = this.readAddressCompositions(addressId, limit + 1, cursor);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit && last ? [last.overlayTimestamp, last.id] : null };
  }

  private readAddressCompositions(addressId: string, limit: number, cursor?: [string, string]): Composition[] {
    const validAddressId = assertNonEmptyString(addressId, "addressId");
    try {
      const rows = this.db
        .prepare(
          `SELECT * FROM compositions
           WHERE address_id = ? ${cursor ? "AND (overlay_timestamp, id) < (?, ?)" : ""}
           ORDER BY overlay_timestamp DESC, id DESC LIMIT ?`,
        )
        .all(validAddressId, ...(cursor ?? []), limit) as unknown as CompositionRow[];
      return rows.map(mapComposition);
    } catch (error) {
      throw toPersistenceError(
        error,
        "db_error",
        "truy vấn compositions theo địa chỉ",
      );
    }
  }

  // ---- Encrypted OAuth credentials ----

  saveEncryptedRefreshToken(
    plaintextRefreshToken: string,
    explicitKeyBase64?: string,
  ): void {
    const encrypted = encryptSecret(plaintextRefreshToken, explicitKeyBase64);
    try {
      this.db
        .prepare(
          `INSERT INTO app_credentials (key, encrypted_value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = excluded.updated_at`,
        )
        .run(REFRESH_TOKEN_CREDENTIAL_KEY, encrypted, nowIso());
    } catch (error) {
      throw toPersistenceError(error, "db_error", "lưu refresh token đã mã hóa");
    }
  }

  getDecryptedRefreshToken(explicitKeyBase64?: string): string | null {
    try {
      const row = this.db
        .prepare("SELECT encrypted_value FROM app_credentials WHERE key = ?")
        .get(REFRESH_TOKEN_CREDENTIAL_KEY) as
        | { encrypted_value: string }
        | undefined;
      if (!row) return null;
      return decryptSecret(row.encrypted_value, explicitKeyBase64);
    } catch (error) {
      if (isPersistenceError(error)) throw error;
      throw toPersistenceError(error, "db_error", "đọc refresh token đã mã hóa");
    }
  }

  getRawEncryptedRefreshToken(): string | null {
    try {
      const row = this.db
        .prepare("SELECT encrypted_value FROM app_credentials WHERE key = ?")
        .get(REFRESH_TOKEN_CREDENTIAL_KEY) as
        | { encrypted_value: string }
        | undefined;
      return row?.encrypted_value ?? null;
    } catch (error) {
      throw toPersistenceError(error, "db_error", "đọc credential row");
    }
  }
}

export function getDefaultRepository(): PersistenceRepository {
  return new PersistenceRepository(getDefaultDb());
}

/**
 * Resolves the active Drive adapter for server Route Handlers.
 * Fails explicitly with `config_error` when OAuth credentials are missing.
 */
interface OriginalPhotoUpload {
  bytes: Uint8Array;
  mimeType: string;
  fileName?: string;
  width?: number | null;
  height?: number | null;
  correlationKey: string;
  id?: string;
}

type OriginalPhotoUploadResult = { photo: OriginalPhoto; uploaded: boolean };
const uploadState = globalThis as typeof globalThis & {
  photoOverlayPhotoUploads?: WeakMap<DatabaseSync, Map<string, Promise<OriginalPhotoUploadResult>>>;
  photoOverlayFakeDrive?: FakeDriveAdapter;
};

export function getDriveAdapter(repo?: PersistenceRepository): DriveAdapter {
  const mode = process.env.PHOTO_OVERLAY_DRIVE_MODE ?? "google";
  if (mode === "fake") return (uploadState.photoOverlayFakeDrive ??= new FakeDriveAdapter());
  if (mode !== "google") throw new PersistenceError("config_error", "PHOTO_OVERLAY_DRIVE_MODE phải là google hoặc fake.");
  const encryptedFromDb = (repo ?? getDefaultRepository()).getRawEncryptedRefreshToken();
  return new GoogleDriveAdapter({
    encryptedRefreshToken: encryptedFromDb ?? undefined,
  });
}
