import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_ENV } from "./apiAuth";
import { authorizeApiRequest } from "./apiRouteAuth";

afterEach(() => vi.unstubAllEnvs());

function makeRequest(path: string, authorization?: string): Request {
  return new Request(`http://127.0.0.1:3000${path}`, {
    headers: authorization ? { Authorization: authorization } : undefined,
  });
}

describe("authorizeApiRequest", () => {
  it("allows every route when PHOTO_OVERLAY_ACCESS_TOKEN is unset", () => {
    vi.stubEnv(ACCESS_TOKEN_ENV, undefined);
    expect(authorizeApiRequest(makeRequest("/api/photos"))).toBeNull();
    expect(authorizeApiRequest(makeRequest("/api/config"))).toBeNull();
    expect(authorizeApiRequest(makeRequest("/api/sessions/abc/edits"))).toBeNull();
    expect(authorizeApiRequest(makeRequest("/api/migration/import"))).toBeNull();
  });

  it("returns 401 JSON auth_required for every route when token is configured and missing or wrong", async () => {
    const secret = "owner-secret-value";
    vi.stubEnv(ACCESS_TOKEN_ENV, secret);
    const cases: Array<[string, string | undefined]> = [
      ["/api/photos", undefined],
      ["/api/photos", "Bearer wrong"],
      ["/api/photos/abc", "Bearer owner-secret-valu"],
      ["/api/photos/abc/content", "Bearer owner-secret-value-extra"],
      ["/api/config", undefined],
      ["/api/config", "Bearer wrong"],
      ["/api/addresses", "Basic owner-secret-value"],
      ["/api/compositions/abc", "owner-secret-value"],
      ["/api/sessions", undefined],
      ["/api/sessions/abc/edits", "Bearer wrong"],
      ["/api/sessions/assets/abc/content", undefined],
      ["/api/migration/import", "Bearer wrong"],
    ];
    for (const [path, authorization] of cases) {
      const response = authorizeApiRequest(makeRequest(path, authorization));
      expect(response).toBeInstanceOf(Response);
      expect(response?.status).toBe(401);
      expect(response?.headers.get("content-type")).toContain("application/json");
      expect(response?.headers.get("cache-control")).toBe("no-store");
      const body = await response?.json();
      expect(body).toEqual({
        error: { code: "auth_required", message: expect.any(String) },
      });
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });

  it("allows every route when a valid Bearer token is supplied, including /api/config", async () => {
    vi.stubEnv(ACCESS_TOKEN_ENV, "owner-secret-value");
    for (const path of [
      "/api/config",
      "/api/photos",
      "/api/addresses/abc",
      "/api/compositions",
      "/api/sessions",
      "/api/sessions/abc",
      "/api/sessions/assets/abc/content",
      "/api/migration/import",
    ]) {
      expect(
        authorizeApiRequest(makeRequest(path, "Bearer owner-secret-value")),
      ).toBeNull();
    }
    expect(
      authorizeApiRequest(makeRequest("/api/config", "bearer owner-secret-value")),
    ).toBeNull();
  });
});
