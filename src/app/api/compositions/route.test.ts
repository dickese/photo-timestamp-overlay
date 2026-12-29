import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { closeDefaultDb } from "../../../lib/sqliteDb";
import { getDefaultRepository, getDriveAdapter } from "../../../lib/persistenceRepository";
import { FakeDriveAdapter } from "../../../lib/driveAdapter";
import { DEFAULT_OVERLAY_CONFIG } from "../../../types/overlay";
import { POST } from "./route";

vi.mock("@/lib/apiRouteAuth", () => import("../../../lib/apiRouteAuth"));
vi.mock("@/lib/apiResponse", () => import("../../../lib/apiResponse"));
vi.mock("@/lib/persistenceRepository", () => import("../../../lib/persistenceRepository"));
vi.mock("@/lib/persistenceErrors", () => import("../../../lib/persistenceErrors"));
vi.mock("@/types/overlay", () => import("../../../types/overlay"));

afterEach(() => {
  closeDefaultDb();
  vi.unstubAllEnvs();
});

it("reuses only photo/address through the authorized POST and does not upload or mutate source data", async () => {
  vi.stubEnv("PHOTO_OVERLAY_DB_PATH", ":memory:");
  vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "fake");
  vi.stubEnv("PHOTO_OVERLAY_ACCESS_TOKEN", "reuse-token");
  const repo = getDefaultRepository();
  const drive = getDriveAdapter(repo);
  expect(drive).toBeInstanceOf(FakeDriveAdapter);
  const fake = drive as FakeDriveAdapter;
  const { photo } = await repo.uploadOriginalPhotoIdempotent({
    correlationKey: "source-image", bytes: Uint8Array.of(1, 2, 3), mimeType: "image/png",
  }, fake);
  const files = fake.listFileIds();
  const uploads = fake.uploadCalls;
  const address = repo.createSavedAddress({ streetLine: "64 Đường 2", wardName: "Trường Thọ", provinceName: "TPHCM" });
  const source = repo.createComposition({ photoId: photo.id, addressId: address.id, overlayTimestamp: "2026-12-29T10:10:00",
    overlayConfig: { ...DEFAULT_OVERLAY_CONFIG, rightMargin: DEFAULT_OVERLAY_CONFIG.rightMargin + 5 } });

  const body = { reuseFromId: source.id, id: "client-retry-id", photoId: "ignored", addressId: "ignored", overlayTimestamp: source.overlayTimestamp, overlayConfig: source.overlayConfig };
  const post = (payload: object, auth = true) => POST(new NextRequest("http://localhost/api/compositions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer reuse-token" } : {}) },
    body: JSON.stringify(payload),
  }));
  expect((await post(body, false)).status).toBe(401);
  expect((await post({ ...body, reuseFromId: "missing" })).status).toBe(404);
  expect((await post({ ...body, id: source.id })).status).toBe(409);
  expect((await post({ photoId: photo.id, addressId: address.id, overlayTimestamp: "" })).status).toBe(400);
  const created = await post(body);
  expect(created.status).toBe(201);
  const { composition } = await created.json();
  expect(composition.id).not.toBe(source.id);
  expect(composition).toMatchObject({ id: body.id, photoId: source.photoId, addressId: source.addressId, overlayTimestamp: "", overlayConfig: DEFAULT_OVERLAY_CONFIG });
  expect(composition.overlayConfig).not.toEqual(source.overlayConfig);
  const retry = await post(body);
  expect(retry.status).toBe(200);
  expect((await retry.json()).composition).toEqual(composition);
  expect(repo.listCompositions()).toHaveLength(2);
  expect(repo.getCompositionById(source.id)).toEqual(source);
  expect(repo.getSavedAddressById(address.id)).toEqual(address);
  expect(repo.getOriginalPhotoById(photo.id)).toEqual(photo);
  expect(fake.listFileIds()).toEqual(files);
  expect(fake.uploadCalls).toBe(uploads);
});
