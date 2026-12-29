import { PersistenceError } from "./persistenceErrors";
import type { PersistenceErrorCode } from "../types/persistence";

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, { cache: "no-store", ...init });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new PersistenceError("transient_network", "Không kết nối được với máy chủ. Hãy thử lại.", { cause: error });
  }
  if (response.ok) return response;
  const payload = await response.json().catch(() => null) as { error?: { code?: PersistenceErrorCode; message?: string } } | null;
  throw new PersistenceError(payload?.error?.code ?? "db_error", payload?.error?.message ?? `Yêu cầu thất bại (HTTP ${response.status}).`, { httpStatus: response.status });
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await apiFetch(path, init)).json() as Promise<T>;
}

export function jsonRequest(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
