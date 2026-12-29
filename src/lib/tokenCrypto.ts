/**
 * Server-only AES-256-GCM encryption for OAuth secrets (e.g., refresh tokens)
 * stored at rest in SQLite.
 *
 * The 32-byte key must be supplied separately via `PHOTO_OVERLAY_ENCRYPTION_KEY`
 * (base64-encoded), never stored inside SQLite or the Docker DB volume.
 * Secret values and keys are never logged.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { PersistenceError } from "./persistenceErrors";

export const ENCRYPTION_KEY_ENV = "PHOTO_OVERLAY_ENCRYPTION_KEY";
const PAYLOAD_VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;

function assertServerRuntime(): void {
  if (typeof window !== "undefined") {
    throw new PersistenceError(
      "config_error",
      "Module mã hóa token chỉ được phép chạy phía server.",
    );
  }
}

export function resolveEncryptionKey(explicitKeyBase64?: string): Buffer {
  assertServerRuntime();
  const raw = explicitKeyBase64 ?? process.env[ENCRYPTION_KEY_ENV];
  if (!raw || raw.trim().length === 0) {
    throw new PersistenceError(
      "config_error",
      `Thiếu khóa mã hóa ${ENCRYPTION_KEY_ENV} (base64, 32 byte).`,
    );
  }

  const decoded = Buffer.from(raw.trim(), "base64");
  if (decoded.length !== KEY_BYTES) {
    throw new PersistenceError(
      "config_error",
      `Khóa mã hóa ${ENCRYPTION_KEY_ENV} không hợp lệ: cần đúng ${KEY_BYTES} byte sau khi giải mã base64.`,
    );
  }
  return decoded;
}

/**
 * Encrypts plaintext into `v1:<iv_b64>:<authTag_b64>:<ciphertext_b64>`.
 * Uses a fresh cryptographically random 12-byte IV on every call.
 */
export function encryptSecret(
  plaintext: string,
  explicitKeyBase64?: string,
): string {
  assertServerRuntime();
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new PersistenceError(
      "validation_error",
      "Giá trị secret cần mã hóa không được để trống.",
    );
  }

  const key = resolveEncryptionKey(explicitKeyBase64);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    PAYLOAD_VERSION,
    iv.toString("base64"),
    authTag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/**
 * Decrypts a payload produced by `encryptSecret`.
 * Fails clearly with `config_error` when key is missing/wrong or payload is tampered.
 */
export function decryptSecret(
  payload: string,
  explicitKeyBase64?: string,
): string {
  assertServerRuntime();
  if (typeof payload !== "string" || payload.length === 0) {
    throw new PersistenceError(
      "config_error",
      "Dữ liệu token đã mã hóa trống hoặc không hợp lệ.",
    );
  }

  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== PAYLOAD_VERSION) {
    throw new PersistenceError(
      "config_error",
      "Định dạng token đã mã hóa không được hỗ trợ.",
    );
  }

  const key = resolveEncryptionKey(explicitKeyBase64);
  const iv = Buffer.from(parts[1], "base64");
  const authTag = Buffer.from(parts[2], "base64");
  const ciphertext = Buffer.from(parts[3], "base64");

  if (iv.length !== IV_BYTES || authTag.length !== TAG_BYTES) {
    throw new PersistenceError(
      "config_error",
      "Dữ liệu token đã mã hóa bị hỏng (IV/tag không hợp lệ).",
    );
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch (error) {
    throw new PersistenceError(
      "config_error",
      "Không thể giải mã token: khóa mã hóa không khớp hoặc dữ liệu đã bị thay đổi.",
      { cause: error },
    );
  }
}

/** Utility to generate a valid random 32-byte base64 key (for tests/setup docs). */
export function generateEncryptionKeyBase64(): string {
  assertServerRuntime();
  return randomBytes(KEY_BYTES).toString("base64");
}
