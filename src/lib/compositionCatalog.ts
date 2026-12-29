import { apiJson, jsonRequest } from "./clientApi";
import { PersistenceError } from "./persistenceErrors";
import type { Composition, SavedAddress } from "../types/persistence";

export const addressApiPath = (id: string) => `/api/addresses/${encodeURIComponent(id)}`;
export const addressCompositionsPath = (id: string) => `/addresses/${encodeURIComponent(id)}/compositions`;
export const compositionDetailPath = (id: string) => `/compositions/${encodeURIComponent(id)}`;

function loadComposition(id: string, signal?: AbortSignal) {
  return apiJson<{ composition: Composition }>(`/api${compositionDetailPath(id)}`, { signal });
}

async function withAddress(composition: Composition, signal?: AbortSignal) {
  const { address } = await apiJson<{ address: SavedAddress }>(addressApiPath(composition.addressId), { signal });
  return { composition, address };
}

export async function loadCompositionWithAddress(id: string, signal?: AbortSignal) {
  const { composition } = await loadComposition(id, signal);
  return withAddress(composition, signal);
}

export async function loadLinkedComposition(id: string | null, signal?: AbortSignal) {
  if (!id) return null;
  const result = await loadComposition(id, signal).catch((error: unknown) => {
    if (error instanceof PersistenceError && error.code === "not_found") return null;
    throw error;
  });
  // A missing related address isn't a missing composition link.
  return result ? withAddress(result.composition, signal) : null;
}

export function reuseComposition(sourceId: string, id: string) {
  return apiJson<{ composition: Composition }>("/api/compositions", jsonRequest("POST", { reuseFromId: sourceId, id }));
}

export function searchAddresses(q: string, signal: AbortSignal) {
  return apiJson<{ items: SavedAddress[] }>(`/api/addresses?${new URLSearchParams({ q })}`, { signal });
}

export function loadAddressCompositions(id: string, limit: number, signal: AbortSignal, cursor?: string) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  return apiJson<{ items: Composition[]; nextCursor: string | null }>(`${addressApiPath(id)}/compositions?${params}`, { signal });
}

export function catalogError(error: unknown) {
  return error instanceof PersistenceError ? `[${error.code}] ${error.message}` : error instanceof Error ? error.message : "Thao tác thất bại.";
}
