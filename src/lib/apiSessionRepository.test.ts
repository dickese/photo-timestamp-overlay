import { afterEach, expect, it, vi } from "vitest";
import { getAsset, getSession, listSessions, saveAsset, upsertEdit } from "./apiSessionRepository";
import { sessionContentKey } from "./contentFingerprint";
import type { AssetMetadata } from "../types/session";

afterEach(() => vi.unstubAllGlobals());

it("uses multipart with a stable correlation key and reads bytes from the content response", async () => {
  const blob = new Blob(["original"], { type: "image/jpeg" });
  const metadata: AssetMetadata = {
    assetId: "a b", kind: "image", mimeType: blob.type, fileName: "ảnh.jpg", size: blob.size,
    width: 960, height: 1280, createdAt: "2026-12-24T00:00:00.000Z",
  };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(blob, { headers: { "X-Asset-Metadata": encodeURIComponent(JSON.stringify(metadata)) } }));
  vi.stubGlobal("fetch", fetch);
  await saveAsset({ ...metadata, blob });
  const [path, init] = fetch.mock.calls[0];
  expect(path).toBe("/api/sessions/assets/a%20b/content");
  expect(init?.method).toBe("PUT");
  expect((init?.body as FormData).get("correlationKey")).toBe(await sessionContentKey(blob, blob.type, "image"));
  expect(await ((init?.body as FormData).get("file") as File).text()).toBe("original");
  const stored = await getAsset(metadata.assetId);
  expect(stored?.fileName).toBe("ảnh.jpg");
  expect(await stored?.blob.text()).toBe("original");
});

it("sends metadata-only edit writes and distinguishes not-found from unavailable transport", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ error: { code: "not_found", message: "Missing" } }, { status: 404 }))
    .mockRejectedValueOnce(new TypeError("offline"));
  vi.stubGlobal("fetch", fetch);
  const edit = { sessionId: "sess", assetId: "img", order: 0, folderNumber: null, timestampValue: "", addressLines: ["", "", ""] as [string, string, string] };
  await upsertEdit(edit);
  expect(fetch.mock.calls[0][0]).toBe("/api/sessions/sess/edits");
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual(edit);
  expect(await getSession("missing")).toBeUndefined();
  await expect(listSessions()).rejects.toMatchObject({ kind: "storage", cause: { code: "transient_network" } });
});
