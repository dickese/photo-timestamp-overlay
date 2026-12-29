import { apiJson, jsonRequest } from "./clientApi";
import { PersistenceError } from "./persistenceErrors";
import type { Composition, SavedAddress } from "../types/persistence";

export const addressApiPath = (id: string) => `/api/addresses/${encodeURIComponent(id)}`;
export const addressCompositionsPath = (id: string) => `/addresses/${encodeURIComponent(id)}/compositions`;
export const compositionDetailPath = (id: string) => `/compositions/${encodeURIComponent(id)}`;

export async function loadCompositionWithAddress(id: string, signal?: AbortSignal) {
  const { composition } = await apiJson<{ composition: Composition }>(`/api${compositionDetailPath(id)}`, { signal });
  const { address } = await apiJson<{ address: SavedAddress }>(addressApiPath(composition.addressId), { signal });
  return { composition, address };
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
