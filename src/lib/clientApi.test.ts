import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_REQUIRED_EVENT,
  OWNER_TOKEN_STORAGE_KEY,
  apiFetch,
  clearOwnerToken,
  fetchAccessConfig,
  getOwnerToken,
  jsonRequest,
  setOwnerToken,
} from "./clientApi";
import { PersistenceError } from "./persistenceErrors";

class MemoryStorage {
  private readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

let storage: MemoryStorage;
let dispatchedEvents: string[];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  storage = new MemoryStorage();
  dispatchedEvents = [];
  const win = {
    sessionStorage: storage,
    dispatchEvent: (event: Event) => {
      dispatchedEvents.push(event.type);
      return true;
    },
  };
  vi.stubGlobal("window", win);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function okResponse(): Response {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function unauthorizedResponse(): Response {
  return new Response(
    JSON.stringify({
      error: { code: "auth_required", message: "Cần mã truy cập chủ sở hữu hợp lệ (Authorization: Bearer)." },
    }),
    { status: 401, headers: { "Content-Type": "application/json" } },
  );
}

describe("owner token storage", () => {
  it("stores the token in sessionStorage only, trimmed, and clears it", () => {
    expect(getOwnerToken()).toBeNull();
    setOwnerToken("  owner-secret  ");
    expect(storage.getItem(OWNER_TOKEN_STORAGE_KEY)).toBe("owner-secret");
    expect(getOwnerToken()).toBe("owner-secret");
    setOwnerToken("");
    expect(storage.getItem(OWNER_TOKEN_STORAGE_KEY)).toBeNull();
    expect(getOwnerToken()).toBeNull();
    setOwnerToken("owner-secret");
    clearOwnerToken();
    expect(getOwnerToken()).toBeNull();
  });

  it("treats whitespace-only tokens as absent", () => {
    storage.setItem(OWNER_TOKEN_STORAGE_KEY, "   ");
    expect(getOwnerToken()).toBeNull();
  });
});

describe("apiFetch auth header", () => {
  it("attaches Authorization: Bearer from sessionStorage", async () => {
    setOwnerToken("owner-secret");
    fetchMock.mockResolvedValue(okResponse());

    await apiFetch("/api/photos");

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer owner-secret");
    expect(init.cache).toBe("no-store");
  });

  it("omits Authorization when no token is stored", async () => {
    fetchMock.mockResolvedValue(okResponse());

    await apiFetch("/api/photos");

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.has("Authorization")).toBe(false);
  });

  it("does not attach the stored token to a non-local API path", async () => {
    setOwnerToken("owner-secret");
    fetchMock.mockResolvedValue(okResponse());
    await apiFetch("https://example.test/api/photos");
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Headers;
    expect(headers.has("Authorization")).toBe(false);
  });

  it("keeps an explicit Authorization header and jsonRequest headers", async () => {
    setOwnerToken("stored-secret");
    fetchMock.mockResolvedValue(okResponse());

    await apiFetch("/api/config", { headers: { Authorization: "Bearer candidate" } });
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers instanceof Headers).toBe(true);
    expect(((fetchMock.mock.calls[0][1] as RequestInit).headers as Headers).get("Authorization")).toBe(
      "Bearer candidate",
    );

    await apiFetch("/api/sessions", jsonRequest("POST", { name: "x" }));
    const headers = (fetchMock.mock.calls[1][1] as RequestInit).headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer stored-secret");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("maps 401 auth_required responses to PersistenceError and fires the auth event", async () => {
    fetchMock.mockResolvedValue(unauthorizedResponse());

    await expect(apiFetch("/api/photos")).rejects.toMatchObject({
      name: "PersistenceError",
      code: "auth_required",
      httpStatus: 401,
    });
    expect(dispatchedEvents).toContain(AUTH_REQUIRED_EVENT);
  });

  it("maps a 401 without a JSON body to auth_required", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));

    const error = await apiFetch("/api/photos").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PersistenceError);
    expect((error as PersistenceError).code).toBe("auth_required");
    expect(dispatchedEvents).toContain(AUTH_REQUIRED_EVENT);
  });

  it("keeps non-auth errors unchanged", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "not_found", message: "Thiếu." } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(apiFetch("/api/photos/x")).rejects.toMatchObject({
      code: "not_found",
      httpStatus: 404,
    });
    expect(dispatchedEvents).not.toContain(AUTH_REQUIRED_EVENT);
  });
});

describe("fetchAccessConfig", () => {
  it("uses the stored token by default", async () => {
    setOwnerToken("owner-secret");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ authRequired: true, authenticated: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const config = await fetchAccessConfig();

    expect(config).toEqual({ authRequired: true, authenticated: true });
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer owner-secret");
  });

  it("sends the override token during owner login", async () => {
    setOwnerToken("stale-secret");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ authRequired: true, authenticated: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await fetchAccessConfig("new-secret");

    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer new-secret");
  });

  it("treats 401 auth_required from /api/config as a wrong token", async () => {
    fetchMock.mockResolvedValue(unauthorizedResponse());

    await expect(fetchAccessConfig("wrong")).rejects.toMatchObject({
      code: "auth_required",
      httpStatus: 401,
    });
  });
});
