import type { AssetMetadata, AssetRecord, CreateSessionInput, EditRecord, FolderRecord, SessionPatch, SessionRecord } from "../types/session";
import { apiFetch, apiJson, jsonRequest } from "./clientApi";
import { sessionContentKey } from "./contentFingerprint";
import { PersistenceError } from "./persistenceErrors";

export type { CreateSessionInput, SessionPatch } from "../types/session";
export type SessionStorageErrorKind = "quota" | "storage";

export class SessionStorageError extends Error {
  constructor(readonly kind: SessionStorageErrorKind, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "SessionStorageError";
  }
}

export function newSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function sessionRequest<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PersistenceError) {
      throw new SessionStorageError(error.code === "drive_storage_full" ? "quota" : "storage", `[${error.code}] ${error.message}`, error);
    }
    throw new SessionStorageError("storage", "Không đọc được phản hồi lưu trữ từ máy chủ. Hãy thử lại.", error);
  }
}

async function optional<T>(work: () => Promise<T>): Promise<T | undefined> {
  try { return await work(); } catch (error) {
    if (error instanceof PersistenceError && error.code === "not_found") return undefined;
    throw error;
  }
}

const root = "/api/sessions";
const sessionPath = (id: string) => `${root}/${encodeURIComponent(id)}`;
const assetPath = (id: string) => `${root}/assets/${encodeURIComponent(id)}/content`;

export function createSession(input: CreateSessionInput): Promise<SessionRecord> {
  return sessionRequest(async () => (await apiJson<{ session: SessionRecord }>(root, jsonRequest("POST", input))).session);
}

export function listSessions(): Promise<SessionRecord[]> {
  return sessionRequest(async () => (await apiJson<{ items: SessionRecord[] }>(root)).items);
}

export function getSession(id: string): Promise<SessionRecord | undefined> {
  return sessionRequest(() => optional(async () => (await apiJson<{ session: SessionRecord }>(sessionPath(id))).session));
}

export function updateSession(id: string, patch: SessionPatch): Promise<SessionRecord | undefined> {
  return sessionRequest(() => optional(async () => (await apiJson<{ session: SessionRecord }>(sessionPath(id), jsonRequest("PATCH", patch))).session));
}

export async function deleteSession(id: string): Promise<void> {
  await sessionRequest(() => apiFetch(sessionPath(id), { method: "DELETE" }));
}

export async function saveAsset({ blob, ...metadata }: AssetRecord): Promise<void> {
  await sessionRequest(async () => {
    const body = new FormData();
    body.set("file", blob, metadata.fileName);
    body.set("metadata", JSON.stringify(metadata));
    body.set("correlationKey", await sessionContentKey(blob, metadata.mimeType, metadata.kind));
    return apiFetch(assetPath(metadata.assetId), { method: "PUT", body });
  });
}

export function getAsset(id: string): Promise<AssetRecord | undefined> {
  return sessionRequest(() => optional(async () => {
    const response = await apiFetch(assetPath(id));
    const metadata = JSON.parse(decodeURIComponent(response.headers.get("X-Asset-Metadata") ?? "")) as AssetMetadata;
    return { ...metadata, blob: await response.blob() };
  }));
}

export async function upsertEdit(edit: EditRecord): Promise<void> {
  await sessionRequest(() => apiFetch(`${sessionPath(edit.sessionId)}/edits`, jsonRequest("PUT", edit)));
}

export async function deleteEdit(id: string, assetId: string): Promise<void> {
  await sessionRequest(() => apiFetch(`${sessionPath(id)}/edits/${encodeURIComponent(assetId)}`, { method: "DELETE" }));
}

export function listEdits(id: string): Promise<EditRecord[]> {
  return sessionRequest(async () => (await apiJson<{ items: EditRecord[] }>(`${sessionPath(id)}/edits`)).items);
}

export async function upsertFolder(folder: FolderRecord): Promise<void> {
  await sessionRequest(() => apiFetch(`${sessionPath(folder.sessionId)}/folders`, jsonRequest("PUT", folder)));
}

export function listFolders(id: string): Promise<FolderRecord[]> {
  return sessionRequest(async () => (await apiJson<{ items: FolderRecord[] }>(`${sessionPath(id)}/folders`)).items);
}
