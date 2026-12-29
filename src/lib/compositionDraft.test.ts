import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_OVERLAY_CONFIG } from "../types/overlay";
import { originalPhotoCorrelationKey, scheduleCompositionSave } from "./compositionDraft";
import { FakeDriveAdapter, type DriveUploadInput } from "./driveAdapter";
import { PersistenceError } from "./persistenceErrors";
import { PersistenceRepository } from "./persistenceRepository";
import { openDatabase } from "./sqliteDb";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reselects the same original after Drive accepted it but the upload response was lost", async () => {
  class LostResponseDrive extends FakeDriveAdapter {
    override async uploadOriginal(input: DriveUploadInput): Promise<never> {
      await super.uploadOriginal(input);
      throw new PersistenceError("transient_network", "Lost Drive upload response");
    }
  }

  const drive = new LostResponseDrive();
  const db = openDatabase(":memory:");
  const upload = async (file: File) => new PersistenceRepository(db).uploadOriginalPhotoIdempotent({
    correlationKey: await originalPhotoCorrelationKey(file),
    bytes: new Uint8Array(await file.arrayBuffer()),
    mimeType: file.type,
  }, drive);

  try {
    const first = new File(["original bytes"], "first.jpeg", { type: "image/jpeg", lastModified: 1 });
    await expect(upload(first)).rejects.toMatchObject({ code: "transient_network" });
    const [driveFileId] = drive.listFileIds();
    const reselected = new File(["original bytes"], "other.jpeg", { type: "image/jpeg", lastModified: 2 });
    const retry = await upload(reselected);
    expect(retry).toMatchObject({ photo: { driveFileId, uploadState: "completed" }, uploaded: false });
    expect(drive.listFileIds()).toEqual([driveFileId]);
    expect(drive.uploadCalls).toBe(1);
    expect(await originalPhotoCorrelationKey(new File(["changed bytes!"], "first.jpeg", { type: first.type })))
      .not.toBe(await originalPhotoCorrelationKey(first));
  } finally {
    db.close();
  }
});

it("sends exactly one PATCH with the last draft 400 ms after rapid edits", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn(async () => Response.json({ composition: { id: "composition-id" } }));
  vi.stubGlobal("fetch", fetchMock);
  const saved = vi.fn();
  const error = vi.fn();
  const draft = { photoId: "photo", addressId: "address", overlayTimestamp: "2026-12-29T10:00:00", overlayConfig: DEFAULT_OVERLAY_CONFIG };
  const finalDraft = { ...draft, addressId: "final-address", overlayTimestamp: "2026-12-29T11:00:00" };
  const schedule = (value: typeof draft) => scheduleCompositionSave("composition-id", value, vi.fn(), saved, error, vi.fn());

  const cancelFirst = schedule(draft);
  await vi.advanceTimersByTimeAsync(100);
  cancelFirst();
  const cancelSecond = schedule({ ...draft, addressId: "intermediate" });
  await vi.advanceTimersByTimeAsync(100);
  cancelSecond();
  schedule(finalDraft);
  await vi.advanceTimersByTimeAsync(399);
  expect(fetchMock).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/compositions/composition-id", expect.objectContaining({
    method: "PATCH", body: JSON.stringify(finalDraft),
  }));
  expect(saved).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
});
