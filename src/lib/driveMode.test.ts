import { afterEach, expect, it, vi } from "vitest";
import { FakeDriveAdapter } from "./driveAdapter";
import { getDriveAdapter, type PersistenceRepository } from "./persistenceRepository";

afterEach(() => vi.unstubAllEnvs());

it("only uses the shared fake Drive when explicitly requested", async () => {
  vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "fake");
  expect(getDriveAdapter()).toBeInstanceOf(FakeDriveAdapter);
  expect(getDriveAdapter()).toBe(getDriveAdapter());
  vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", undefined);
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", undefined);
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", undefined);
  const repo = { getRawEncryptedRefreshToken: () => null } as unknown as PersistenceRepository;
  expect(() => getDriveAdapter(repo)).toThrow(expect.objectContaining({ code: "config_error" }));
  vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "typo");
  expect(() => getDriveAdapter()).toThrow(expect.objectContaining({ code: "config_error" }));
});
