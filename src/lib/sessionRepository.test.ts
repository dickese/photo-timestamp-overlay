import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSession,
  deleteSession,
  getAsset,
  getSession,
  listEdits,
  listSessions,
  newSessionId,
  saveAsset,
  SessionStorageError,
  upsertEdit,
} from "./sessionRepository";
import type { AssetRecord, EditRecord } from "../types/session";

function asset(assetId: string, text: string): AssetRecord {
  const blob = new Blob([text], { type: "image/jpeg" });
  return {
    assetId,
    blob,
    mimeType: "image/jpeg",
    fileName: `${assetId}.jpg`,
    size: blob.size,
    width: 960,
    height: 1280,
    kind: "image",
    createdAt: "2026-12-24T00:00:00.000Z",
  };
}

function edit(sessionId: string, assetId: string, order = 0): EditRecord {
  return {
    sessionId,
    assetId,
    order,
    folderNumber: null,
    timestampValue: "2026-01-01T08:00:00",
    addressLines: ["1 Đường A", "Xã B", "Hà Nội"],
  };
}

const cleanup: string[] = [];
afterEach(async () => {
  for (const id of cleanup.splice(0)) {
    await deleteSession(id).catch(() => undefined);
  }
});

describe("sessionRepository", () => {
  it("stores asset bytes and metadata separately, linked by assetId", async () => {
    const session = await createSession({ kind: "queue", name: "Phiên test 1" });
    cleanup.push(session.id);
    const assetId = newSessionId();
    await saveAsset(asset(assetId, "original-bytes"));
    await upsertEdit(edit(session.id, assetId));

    const stored = await getAsset(assetId);
    expect(stored?.fileName).toBe(`${assetId}.jpg`);
    expect(stored?.width).toBe(960);
    expect(await stored?.blob.text()).toBe("original-bytes");

    const edits = await listEdits(session.id);
    expect(edits).toHaveLength(1);
    expect(edits[0].assetId).toBe(assetId);
    expect(edits[0].timestampValue).toBe("2026-01-01T08:00:00");

    const sessions = await listSessions();
    expect(sessions.map((s) => s.id)).toContain(session.id);
    expect((await getSession(session.id))?.name).toBe("Phiên test 1");
  });

  it("metadata-only update does not rewrite the asset record", async () => {
    const session = await createSession({ kind: "queue", name: "Phiên test 2" });
    cleanup.push(session.id);
    const assetId = newSessionId();
    const original = asset(assetId, "keep-me");
    await saveAsset(original);
    await upsertEdit(edit(session.id, assetId));

    await upsertEdit({
      ...edit(session.id, assetId),
      timestampValue: "2026-02-02T09:30:00",
      addressLines: ["2 Đường C", "Xã D", "Huế"],
    });

    const after = await getAsset(assetId);
    expect(after?.createdAt).toBe(original.createdAt);
    expect(after?.size).toBe(original.size);
    expect(await after?.blob.text()).toBe("keep-me");
    const edits = await listEdits(session.id);
    expect(edits[0].timestampValue).toBe("2026-02-02T09:30:00");
    expect(edits[0].addressLines[0]).toBe("2 Đường C");
  });

  it("deletes a session but keeps assets still referenced elsewhere", async () => {
    const first = await createSession({ kind: "queue", name: "Phiên test 3a" });
    const second = await createSession({ kind: "batch", name: "Phiên test 3b" });
    cleanup.push(second.id);
    const assetId = newSessionId();
    const onlyFirstId = newSessionId();
    await saveAsset(asset(assetId, "shared"));
    await saveAsset(asset(onlyFirstId, "only-first"));
    await upsertEdit(edit(first.id, assetId));
    await upsertEdit(edit(second.id, assetId));
    await upsertEdit(edit(first.id, onlyFirstId, 1));

    await deleteSession(first.id);

    expect(await getSession(first.id)).toBeUndefined();
    expect(await getAsset(onlyFirstId)).toBeUndefined();
    expect(await getAsset(assetId)).toBeDefined();

    await deleteSession(second.id);
    cleanup.splice(cleanup.indexOf(second.id), 1);
    expect(await getAsset(assetId)).toBeUndefined();
  });

  it("reports unavailable storage when IndexedDB is missing", async () => {
    vi.resetModules();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    // @ts-expect-error simulating a browser without IndexedDB
    delete globalThis.indexedDB;
    try {
      const fresh = await import("./sessionRepository");
      await expect(fresh.listSessions()).rejects.toMatchObject({
        kind: "unavailable",
      } satisfies Partial<SessionStorageError>);
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "indexedDB", descriptor);
      }
      vi.resetModules();
    }
  });
});
