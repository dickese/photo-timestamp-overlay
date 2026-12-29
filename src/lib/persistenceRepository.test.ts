import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OVERLAY_CONFIG } from "../types/overlay";
import { FakeDriveAdapter, GoogleDriveAdapter } from "./driveAdapter";
import { classifyDriveHttpError, PersistenceError } from "./persistenceErrors";
import { PersistenceRepository } from "./persistenceRepository";
import { openDatabase } from "./sqliteDb";
import {
  decryptSecret,
  encryptSecret,
  generateEncryptionKeyBase64,
} from "./tokenCrypto";

function createTestRepo() {
  const db = openDatabase(":memory:");
  const repo = new PersistenceRepository(db);
  return { db, repo };
}

describe("tokenCrypto (AES-256-GCM)", () => {
  it("encrypts and decrypts refresh tokens round-trip without exposing plaintext", () => {
    const key = generateEncryptionKeyBase64();
    const secret = "1//0gFakeRefreshTokenForUnitTestingOnly";
    const encrypted = encryptSecret(secret, key);

    expect(encrypted).not.toContain(secret);
    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(decryptSecret(encrypted, key)).toBe(secret);

    // Random IV ensures repeated encryptions produce distinct ciphertexts.
    const encrypted2 = encryptSecret(secret, key);
    expect(encrypted2).not.toBe(encrypted);
    expect(decryptSecret(encrypted2, key)).toBe(secret);
  });

  it("fails clearly with config_error when key is wrong or missing", () => {
    const keyA = generateEncryptionKeyBase64();
    const keyB = generateEncryptionKeyBase64();
    const encrypted = encryptSecret("secret-token", keyA);

    expect(() => decryptSecret(encrypted, keyB)).toThrowError(PersistenceError);
    try {
      decryptSecret(encrypted, keyB);
    } catch (error) {
      expect((error as PersistenceError).code).toBe("config_error");
    }

    expect(() => encryptSecret("secret-token", "")).toThrowError(PersistenceError);
    expect(() => encryptSecret("secret-token", "not-32-bytes")).toThrowError(
      PersistenceError,
    );
  });

  it("persists only ciphertext in SQLite app_credentials", () => {
    const { db, repo } = createTestRepo();
    const key = generateEncryptionKeyBase64();
    const plaintext = "1//0gSecretStoredInSqlite";

    repo.saveEncryptedRefreshToken(plaintext, key);
    const raw = repo.getRawEncryptedRefreshToken();
    expect(raw).not.toBeNull();
    expect(raw).not.toContain(plaintext);
    expect(repo.getDecryptedRefreshToken(key)).toBe(plaintext);

    db.close();
  });
});

describe("persistenceRepository (SQLite)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shares one OriginalPhoto and one SavedAddress across multiple compositions without duplicating Drive files (AC-001)", async () => {
    const { db, repo } = createTestRepo();
    const drive = new FakeDriveAdapter();
    const bytes = new TextEncoder().encode("original-jpeg-bytes");

    const upload1 = await repo.uploadOriginalPhotoIdempotent(
      {
        bytes,
        mimeType: "image/jpeg",
        fileName: "photo-1.jpg",
        width: 960,
        height: 1280,
        correlationKey: "corr-photo-1",
      },
      drive,
    );
    expect(upload1.uploaded).toBe(true);
    expect(upload1.photo.uploadState).toBe("completed");
    expect(upload1.photo.driveFileId).toBeTruthy();

    // Reusing the same correlationKey never creates a second Drive file.
    const upload2 = await repo.uploadOriginalPhotoIdempotent(
      {
        bytes,
        mimeType: "image/jpeg",
        correlationKey: "corr-photo-1",
      },
      drive,
    );
    expect(upload2.uploaded).toBe(false);
    expect(upload2.photo.id).toBe(upload1.photo.id);
    expect(upload2.photo.driveFileId).toBe(upload1.photo.driveFileId);
    expect(drive.fileCount).toBe(1);
    expect(drive.uploadCalls).toBe(1);

    const addr = repo.createSavedAddress({
      streetLine: "123 Đường Láng",
      wardCode: "001",
      wardName: "Phường Láng",
      provinceCode: "01",
      provinceName: "Hà Nội",
      legacyRegionText: "Quận Đống Đa (cũ)",
      historicalNames: ["Láng Hạ"],
    });

    const c1 = repo.createComposition({
      photoId: upload1.photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-01T08:00:00Z",
    });
    const c2 = repo.createComposition({
      photoId: upload1.photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-02T09:00:00Z",
    });

    expect(c1.photoId).toBe(c2.photoId);
    expect(c1.addressId).toBe(c2.addressId);
    expect(repo.countPhotoReferences(upload1.photo.id)).toBe(2);
    expect(drive.fileCount).toBe(1);
    // Persistent photo records never store Drive URLs.
    expect(Object.keys(upload1.photo).join(",")).not.toMatch(/url/i);

    db.close();
  });

  it("updates composition metadata without touching Drive bytes or creating version history (AC-002)", async () => {
    const { db, repo } = createTestRepo();
    const drive = new FakeDriveAdapter();
    const bytes = new TextEncoder().encode("immutable-bytes");

    const { photo } = await repo.uploadOriginalPhotoIdempotent(
      { bytes, mimeType: "image/jpeg", correlationKey: "corr-meta-only" },
      drive,
    );
    const addr = repo.createSavedAddress({
      streetLine: "10 Nguyễn Huệ",
      wardName: "Phường Bến Nghé",
      provinceName: "TP. Hồ Chí Minh",
    });
    const comp = repo.createComposition({
      photoId: photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-10T10:00:00Z",
      overlayConfig: { ...DEFAULT_OVERLAY_CONFIG },
    });

    const callsBefore = {
      upload: drive.uploadCalls,
      download: drive.downloadCalls,
      delete: drive.deleteCalls,
    };

    const updated = repo.updateComposition(comp.id, {
      overlayTimestamp: "2026-12-11T15:30:00Z",
      overlayConfig: { ...DEFAULT_OVERLAY_CONFIG, fontSize: 44 },
    });

    expect(updated.id).toBe(comp.id);
    expect(updated.overlayTimestamp).toBe("2026-12-11T15:30:00Z");
    expect(updated.overlayConfig.fontSize).toBe(44);
    expect(repo.listCompositions()).toHaveLength(1);
    expect(drive.uploadCalls).toBe(callsBefore.upload);
    expect(drive.downloadCalls).toBe(callsBefore.download);
    expect(drive.deleteCalls).toBe(callsBefore.delete);

    const downloaded = await drive.downloadOriginal(photo.driveFileId!);
    expect(new TextDecoder().decode(downloaded.bytes)).toBe("immutable-bytes");

    db.close();
  });

  it("orders compositionsByAddress by overlayTimestamp DESC, id DESC with limit 3 using the SQLite index (AC-003)", () => {
    const { db, repo } = createTestRepo();
    const photo = repo.createOriginalPhoto({
      mimeType: "image/jpeg",
      sizeBytes: 100,
      correlationKey: "corr-idx",
      driveFileId: "fake-idx-1",
      uploadState: "completed",
    });
    const addr = repo.createSavedAddress({
      streetLine: "1 Trần Hưng Đạo",
      wardName: "Phường Cửa Nam",
      provinceName: "Hà Nội",
    });

    repo.createComposition({
      id: "comp-a",
      photoId: photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-01T08:00:00Z",
    });
    repo.createComposition({
      id: "comp-b",
      photoId: photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-05T08:00:00Z",
    });
    repo.createComposition({
      id: "comp-c",
      photoId: photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-05T08:00:00Z",
    });
    repo.createComposition({
      id: "comp-d",
      photoId: photo.id,
      addressId: addr.id,
      overlayTimestamp: "2026-12-03T08:00:00Z",
    });

    const recent3 = repo.compositionsByAddress(addr.id, 3);
    expect(recent3.map((c) => c.id)).toEqual(["comp-c", "comp-b", "comp-d"]);

    const all = repo.compositionsByAddress(addr.id);
    expect(all.map((c) => c.id)).toEqual(["comp-c", "comp-b", "comp-d", "comp-a"]);

    const plan = db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM compositions WHERE address_id = ? ORDER BY overlay_timestamp DESC, id DESC LIMIT 3",
      )
      .all(addr.id) as Array<{ detail: string }>;
    expect(plan.some((p) => p.detail.includes("idx_compositions_address_ts"))).toBe(
      true,
    );

    db.close();
  });

  it("handles transient Drive failure and retries idempotently without duplicates (AC-004)", async () => {
    const { db, repo } = createTestRepo();
    let failOnce = true;
    const drive = new FakeDriveAdapter({
      beforeUpload: () => {
        if (failOnce) {
          failOnce = false;
          throw new PersistenceError(
            "transient_network",
            "Mạng chập chờn khi upload.",
          );
        }
      },
    });
    const bytes = new TextEncoder().encode("retry-me");

    await expect(
      repo.uploadOriginalPhotoIdempotent(
        { bytes, mimeType: "image/jpeg", correlationKey: "corr-retry-1" },
        drive,
      ),
    ).rejects.toMatchObject({ code: "transient_network" });

    const failedState = repo.getOriginalPhotoByCorrelationKey("corr-retry-1");
    expect(failedState?.uploadState).toBe("failed");
    expect(failedState?.lastErrorCode).toBe("transient_network");
    expect(drive.fileCount).toBe(0);

    const retry = await repo.uploadOriginalPhotoIdempotent(
      { bytes, mimeType: "image/jpeg", correlationKey: "corr-retry-1" },
      drive,
    );
    expect(retry.uploaded).toBe(true);
    expect(retry.photo.uploadState).toBe("completed");
    expect(retry.photo.lastErrorCode).toBeNull();
    expect(retry.photo.driveFileId).toBeTruthy();
    expect(drive.fileCount).toBe(1);

    db.close();
  });

  it("shares one upload for concurrent requests with the same correlation key", async () => {
    const { db, repo } = createTestRepo();
    const drive = new FakeDriveAdapter();
    const input = { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg", correlationKey: "concurrent-photo" };
    try {
      const [first, retry] = await Promise.all([
        repo.uploadOriginalPhotoIdempotent(input, drive),
        new PersistenceRepository(db).uploadOriginalPhotoIdempotent(input, drive),
      ]);
      expect(first.uploaded).toBe(true);
      expect(retry.uploaded).toBe(false);
      expect(first.photo).toEqual(retry.photo);
      expect(drive.uploadCalls).toBe(1);
    } finally {
      db.close();
    }
  });

  it("maps Drive HTTP error statuses to distinct PersistenceError codes and rejects missing Google config", () => {
    expect(
      classifyDriveHttpError(401, "invalid_grant", "refresh").code,
    ).toBe("auth_revoked");
    expect(
      classifyDriveHttpError(404, "File not found", "download").code,
    ).toBe("remote_file_missing");
    expect(
      classifyDriveHttpError(403, "storageQuotaExceeded", "upload").code,
    ).toBe("drive_storage_full");
    expect(
      classifyDriveHttpError(429, "userRateLimitExceeded", "upload").code,
    ).toBe("rate_limited");
    expect(classifyDriveHttpError(503, "Backend Error", "upload").code).toBe(
      "transient_network",
    );

    expect(
      () =>
        new GoogleDriveAdapter({
          clientId: "",
          clientSecret: "",
          encryptedRefreshToken: "",
        }),
    ).toThrowError(PersistenceError);

    const { db, repo } = createTestRepo();
    expect(() =>
      repo.createComposition({
        photoId: "missing-photo",
        addressId: "missing-addr",
        overlayTimestamp: "2026-12-01T00:00:00Z",
      }),
    ).toThrowError(PersistenceError);

    try {
      repo.createComposition({
        photoId: "missing-photo",
        addressId: "missing-addr",
        overlayTimestamp: "2026-12-01T00:00:00Z",
      });
    } catch (error) {
      expect((error as PersistenceError).code).toBe("validation_error");
    }

    db.close();
  });
});
