import { PersistenceError } from "./persistenceErrors";
import type { PersistenceErrorCode } from "../types/persistence";

/** sessionStorage key holding the owner's API access token for this tab only. */
export const OWNER_TOKEN_STORAGE_KEY = "photo-overlay.access-token";
/** Window event fired when an API request requires (re-)authentication. */
export const AUTH_REQUIRED_EVENT = "photo-overlay:auth-required";

export interface AccessConfig {
  authRequired: boolean;
  authenticated: boolean;
}

function ownerTokenStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function getOwnerToken(): string | null {
  const storage = ownerTokenStorage();
  if (!storage) return null;
  try {
    const token = storage.getItem(OWNER_TOKEN_STORAGE_KEY)?.trim() ?? "";
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/** Stores the owner token in sessionStorage only (cleared when the tab closes). */
export function setOwnerToken(token: string): void {
  const storage = ownerTokenStorage();
  if (!storage) return;
  const normalized = token.trim();
  try {
    if (normalized.length > 0) storage.setItem(OWNER_TOKEN_STORAGE_KEY, normalized);
    else storage.removeItem(OWNER_TOKEN_STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode/quota); the request still fails closed with 401.
  }
}

export function clearOwnerToken(): void {
  setOwnerToken("");
}

function notifyAuthRequired(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  } catch {
    // Listener notification is best-effort; the 401 error is still thrown.
  }
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (path.startsWith("/api/") && !headers.has("Authorization")) {
    const token = getOwnerToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(path, { cache: "no-store", ...init, headers });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new PersistenceError("transient_network", "Không kết nối được với máy chủ. Hãy thử lại.", { cause: error });
  }
  if (response.ok) return response;

  const payload = await response.json().catch(() => null) as { error?: { code?: PersistenceErrorCode; message?: string } } | null;
  const code = payload?.error?.code ?? (response.status === 401 ? "auth_required" : "db_error");
  const fallbackMessage = code === "auth_required"
    ? "Cần mã truy cập chủ sở hữu hợp lệ để tiếp tục."
    : `Yêu cầu thất bại (HTTP ${response.status}).`;
  if (code === "auth_required") notifyAuthRequired();
  throw new PersistenceError(code, payload?.error?.message ?? fallbackMessage, { httpStatus: response.status });
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await apiFetch(path, init)).json() as Promise<T>;
}

/** Probes the public `/api/config` endpoint; optional token overrides sessionStorage. */
export async function fetchAccessConfig(tokenOverride?: string): Promise<AccessConfig> {
  const token = tokenOverride?.trim();
  return apiJson<AccessConfig>(
    "/api/config",
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );
}

export function jsonRequest(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
