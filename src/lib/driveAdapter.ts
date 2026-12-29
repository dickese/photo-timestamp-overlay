/**
 * Google Drive adapter boundary for FEAT-005 (original photo bytes only).
 *
 * Uses the non-sensitive `https://www.googleapis.com/auth/drive.file` scope per
 * ADR-002 compliance gate. Provides:
 * - `FakeDriveAdapter`: in-memory test double with upload/file counters and
 *   optional fault injection for retry & migration tests.
 * - `GoogleDriveAdapter`: REST API v3 implementation using native `fetch`
 *   (no `googleapis` dependency). Fails clearly on missing env/credentials.
 */
import { randomUUID } from "node:crypto";
import {
  classifyDriveHttpError,
  PersistenceError,
} from "./persistenceErrors";
import { decryptSecret } from "./tokenCrypto";

export const GOOGLE_DRIVE_FILE_SCOPE =
  "https://www.googleapis.com/auth/drive.file";

export interface DriveUploadInput {
  bytes: Uint8Array;
  mimeType: string;
  fileName?: string;
  correlationKey: string;
}

export interface DriveUploadResult {
  driveFileId: string;
}

export interface DriveDownloadResult {
  bytes: Uint8Array;
  mimeType?: string;
}

export interface DriveAdapter {
  uploadOriginal(input: DriveUploadInput): Promise<DriveUploadResult>;
  downloadOriginal(driveFileId: string): Promise<DriveDownloadResult>;
  deleteOriginal(driveFileId: string): Promise<void>;
  /**
   * Optional idempotency lookup using app-scoped correlation metadata
   * so retries after crashes/restarts do not create duplicate Drive files.
   */
  findByCorrelationKey?(correlationKey: string): Promise<DriveUploadResult | null>;
}

interface StoredFakeFile {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  correlationKey: string;
}

export interface FakeDriveHooks {
  beforeUpload?: (input: DriveUploadInput, attemptIndex: number) => void | Promise<void>;
  beforeDownload?: (driveFileId: string, attemptIndex: number) => void | Promise<void>;
  beforeDelete?: (driveFileId: string, attemptIndex: number) => void | Promise<void>;
}

/**
 * In-memory Drive adapter for deterministic unit/integration tests.
 */
export class FakeDriveAdapter implements DriveAdapter {
  private readonly files = new Map<string, StoredFakeFile>();
  private readonly correlationIndex = new Map<string, string>();
  private readonly hooks: FakeDriveHooks;

  uploadCalls = 0;
  downloadCalls = 0;
  deleteCalls = 0;

  constructor(hooks: FakeDriveHooks = {}) {
    this.hooks = hooks;
  }

  get fileCount(): number {
    return this.files.size;
  }

  listFileIds(): string[] {
    return Array.from(this.files.keys());
  }

  async findByCorrelationKey(
    correlationKey: string,
  ): Promise<DriveUploadResult | null> {
    const existing = this.correlationIndex.get(correlationKey);
    if (!existing || !this.files.has(existing)) return null;
    return { driveFileId: existing };
  }

  async uploadOriginal(input: DriveUploadInput): Promise<DriveUploadResult> {
    const callNumber = ++this.uploadCalls;
    if (this.hooks.beforeUpload) {
      await this.hooks.beforeUpload(input, callNumber);
    }

    const existingId = this.correlationIndex.get(input.correlationKey);
    if (existingId && this.files.has(existingId)) {
      return { driveFileId: existingId };
    }

    const driveFileId = `fake-drive-${randomUUID()}`;
    const copy = new Uint8Array(input.bytes.byteLength);
    copy.set(input.bytes);
    this.files.set(driveFileId, {
      bytes: copy,
      mimeType: input.mimeType,
      fileName: input.fileName ?? `${driveFileId}.bin`,
      correlationKey: input.correlationKey,
    });
    this.correlationIndex.set(input.correlationKey, driveFileId);
    return { driveFileId };
  }

  async downloadOriginal(driveFileId: string): Promise<DriveDownloadResult> {
    const callNumber = ++this.downloadCalls;
    if (this.hooks.beforeDownload) {
      await this.hooks.beforeDownload(driveFileId, callNumber);
    }
    const stored = this.files.get(driveFileId);
    if (!stored) {
      throw new PersistenceError(
        "remote_file_missing",
        `Không tìm thấy file ảnh gốc trên Drive giả lập (id=${driveFileId}).`,
      );
    }
    const copy = new Uint8Array(stored.bytes.byteLength);
    copy.set(stored.bytes);
    return { bytes: copy, mimeType: stored.mimeType };
  }

  async deleteOriginal(driveFileId: string): Promise<void> {
    const callNumber = ++this.deleteCalls;
    if (this.hooks.beforeDelete) {
      await this.hooks.beforeDelete(driveFileId, callNumber);
    }
    const stored = this.files.get(driveFileId);
    if (!stored) {
      throw new PersistenceError(
        "remote_file_missing",
        `Không tìm thấy file cần xóa trên Drive giả lập (id=${driveFileId}).`,
      );
    }
    this.files.delete(driveFileId);
    if (this.correlationIndex.get(stored.correlationKey) === driveFileId) {
      this.correlationIndex.delete(stored.correlationKey);
    }
  }
}

export interface GoogleDriveAdapterConfig {
  clientId?: string;
  clientSecret?: string;
  /** Plaintext refresh token already decrypted from SQLite or env. */
  refreshToken?: string;
  /** Base64 AES-256-GCM encrypted refresh token payload (from SQLite/env). */
  encryptedRefreshToken?: string;
  /** Base64 32-byte encryption key; defaults to `process.env.PHOTO_OVERLAY_ENCRYPTION_KEY`. */
  encryptionKeyBase64?: string;
  /** Optional custom fetch implementation for unit testing. */
  fetchFn?: typeof fetch;
  /** Max retries for transient 429/5xx/network errors (default 2). */
  maxRetries?: number;
  /** Optional base delay ms for exponential backoff (default 150). */
  baseRetryDelayMs?: number;
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_URL =
  "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id";

function escapeDriveQueryValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  bytes: Uint8Array,
  mimeType: string,
): { body: Uint8Array; contentType: string } {
  const boundary = `photo_overlay_${randomUUID().replaceAll("-", "")}`;
  const encoder = new TextEncoder();
  const header = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
  );
  const footer = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(
    header.byteLength + bytes.byteLength + footer.byteLength,
  );
  body.set(header, 0);
  body.set(bytes, header.byteLength);
  body.set(footer, header.byteLength + bytes.byteLength);

  return {
    body,
    contentType: `multipart/related; boundary=${boundary}`,
  };
}

/**
 * Production Google Drive REST API v3 adapter (personal owner mode, `drive.file`).
 * Never fakes success when credentials or env vars are missing.
 */
export class GoogleDriveAdapter implements DriveAdapter {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly refreshToken: string;
  private readonly fetchFn: typeof fetch;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

  constructor(config: GoogleDriveAdapterConfig = {}) {
    const clientId = (
      config.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID
    )?.trim();
    const clientSecret = (
      config.clientSecret ?? process.env.GOOGLE_OAUTH_CLIENT_SECRET
    )?.trim();

    if (!clientId || !clientSecret) {
      throw new PersistenceError(
        "config_error",
        "Thiếu cấu hình GOOGLE_OAUTH_CLIENT_ID hoặc GOOGLE_OAUTH_CLIENT_SECRET.",
      );
    }

    let refreshToken = config.refreshToken?.trim();
    if (!refreshToken) {
      const encrypted = (
        config.encryptedRefreshToken ??
        process.env.GOOGLE_OAUTH_REFRESH_TOKEN_ENCRYPTED
      )?.trim();
      if (!encrypted) {
        throw new PersistenceError(
          "config_error",
          "Thiếu refresh token Google Drive đã mã hóa (trong SQLite hoặc GOOGLE_OAUTH_REFRESH_TOKEN_ENCRYPTED).",
        );
      }
      refreshToken = decryptSecret(encrypted, config.encryptionKeyBase64);
    }

    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.refreshToken = refreshToken;
    this.fetchFn = config.fetchFn ?? fetch;
    this.maxRetries = config.maxRetries ?? 2;
    this.baseRetryDelayMs = config.baseRetryDelayMs ?? 150;
  }

  private async sleepWithJitter(attempt: number): Promise<void> {
    const cap = Math.min(2000, this.baseRetryDelayMs * 2 ** attempt);
    const delay = Math.round(cap * (0.5 + Math.random() * 0.5));
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (
      !forceRefresh &&
      this.cachedAccessToken &&
      this.cachedAccessToken.expiresAtMs > Date.now() + 30_000
    ) {
      return this.cachedAccessToken.token;
    }

    const params = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
      grant_type: "refresh_token",
    });

    let response: Response;
    try {
      response = await this.fetchFn(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
    } catch (error) {
      throw new PersistenceError(
        "transient_network",
        "Không thể kết nối máy chủ OAuth Google.",
        { cause: error },
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw classifyDriveHttpError(response.status, text, "làm mới access token");
    }

    const data = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      throw new PersistenceError(
        "auth_revoked",
        "Phản hồi OAuth Google không chứa access token hợp lệ.",
      );
    }

    const ttlSec = Math.max(60, Number(data.expires_in ?? 3600));
    this.cachedAccessToken = {
      token: data.access_token,
      expiresAtMs: Date.now() + ttlSec * 1000,
    };
    return data.access_token;
  }

  private async authorizedFetch(
    url: string,
    init: RequestInit,
    context: string,
  ): Promise<Response> {
    // A lost response to files.create does not mean that no file was created.
    // Let the repository reconcile by correlation key before another POST.
    const retries = init.method === "POST" ? 0 : this.maxRetries;
    let lastError: PersistenceError | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const token = await this.getAccessToken(attempt > 0 && lastError?.code === "auth_revoked");
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);

      let response: Response;
      try {
        response = await this.fetchFn(url, { ...init, headers });
      } catch (error) {
        lastError = new PersistenceError(
          "transient_network",
          `Lỗi mạng khi ${context}.`,
          { cause: error },
        );
        if (attempt < retries) {
          await this.sleepWithJitter(attempt);
          continue;
        }
        throw lastError;
      }

      if (response.ok) return response;

      const text = await response.text().catch(() => "");
      let classified = classifyDriveHttpError(response.status, text, context);
      if (init.method === "DELETE" && response.status !== 404 && classified.code === "remote_file_missing") {
        // An explicit app-permission refusal (e.g. appNotAuthorizedToFile)
        // is not proof of deletion. Keep the durable cleanup job retryable.
        classified = new PersistenceError("auth_revoked", "Không có quyền xóa tệp trên Google Drive.");
      }

      if (
        (classified.code === "rate_limited" ||
          classified.code === "transient_network") &&
        attempt < retries
      ) {
        lastError = classified;
        await this.sleepWithJitter(attempt);
        continue;
      }

      throw classified;
    }

    throw (
      lastError ??
      new PersistenceError("transient_network", `Thao tác Google Drive thất bại khi ${context}.`)
    );
  }

  async findByCorrelationKey(
    correlationKey: string,
  ): Promise<DriveUploadResult | null> {
    const escaped = escapeDriveQueryValue(correlationKey);
    const query = `appProperties has { key='correlationKey' and value='${escaped}' } and trashed = false`;
    const url = `${DRIVE_FILES_URL}?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=1&spaces=drive`;

    const response = await this.authorizedFetch(
      url,
      { method: "GET" },
      "tìm file Drive theo correlationKey",
    );
    const data = (await response.json()) as { files?: Array<{ id?: string }> };
    const id = data.files?.[0]?.id;
    return id ? { driveFileId: id } : null;
  }

  async uploadOriginal(input: DriveUploadInput): Promise<DriveUploadResult> {
    const metadata = {
      name: input.fileName ?? `photo-${input.correlationKey}`,
      mimeType: input.mimeType,
      appProperties: {
        app: "photo-timestamp-overlay",
        correlationKey: input.correlationKey,
      },
    };
    const { body, contentType } = buildMultipartBody(
      metadata,
      input.bytes,
      input.mimeType,
    );

    const response = await this.authorizedFetch(
      DRIVE_UPLOAD_URL,
      {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: Buffer.from(body),
      },
      "tải ảnh gốc lên Google Drive",
    );

    const data = (await response.json()) as { id?: string };
    if (!data.id) {
      throw new PersistenceError(
        "transient_network",
        "Google Drive không trả về fileId sau khi tải lên.",
      );
    }
    return { driveFileId: data.id };
  }

  async downloadOriginal(driveFileId: string): Promise<DriveDownloadResult> {
    const url = `${DRIVE_FILES_URL}/${encodeURIComponent(driveFileId)}?alt=media`;
    const response = await this.authorizedFetch(
      url,
      { method: "GET" },
      "tải xuống ảnh gốc từ Google Drive",
    );
    const buffer = await response.arrayBuffer();
    return {
      bytes: new Uint8Array(buffer),
      mimeType: response.headers.get("content-type") ?? undefined,
    };
  }

  async deleteOriginal(driveFileId: string): Promise<void> {
    const url = `${DRIVE_FILES_URL}/${encodeURIComponent(driveFileId)}`;
    await this.authorizedFetch(
      url,
      { method: "DELETE" },
      "xóa file ảnh gốc trên Google Drive",
    );
  }
}
