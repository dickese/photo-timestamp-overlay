import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCESS_TOKEN_ENV,
  AUTH_REQUIRED_CODE,
  AUTH_REQUIRED_MESSAGE,
  describeAuthConfig,
  evaluateApiAuth,
  extractBearerToken,
  getConfiguredAccessToken,
  isAuthRequired,
  tokensEqual,
} from "./apiAuth";

afterEach(() => vi.unstubAllEnvs());

describe("getConfiguredAccessToken / isAuthRequired", () => {
  it("treats unset, empty and whitespace tokens as auth disabled", () => {
    vi.stubEnv(ACCESS_TOKEN_ENV, undefined);
    expect(getConfiguredAccessToken()).toBeNull();
    expect(isAuthRequired()).toBe(false);

    vi.stubEnv(ACCESS_TOKEN_ENV, "");
    expect(getConfiguredAccessToken()).toBeNull();
    expect(isAuthRequired()).toBe(false);

    vi.stubEnv(ACCESS_TOKEN_ENV, "   ");
    expect(getConfiguredAccessToken()).toBeNull();
    expect(isAuthRequired()).toBe(false);
  });

  it("trims a configured token and marks auth required", () => {
    vi.stubEnv(ACCESS_TOKEN_ENV, "  owner-secret  ");
    expect(getConfiguredAccessToken()).toBe("owner-secret");
    expect(isAuthRequired()).toBe(true);
  });
});

describe("extractBearerToken", () => {
  it("accepts Bearer scheme case-insensitively and trims surrounding whitespace", () => {
    expect(extractBearerToken("Bearer abc123")).toBe("abc123");
    expect(extractBearerToken("bearer abc123")).toBe("abc123");
    expect(extractBearerToken("  BEARER   abc123  ")).toBe("abc123");
  });

  it("rejects missing, empty or non-Bearer headers", () => {
    expect(extractBearerToken(null)).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
    expect(extractBearerToken("")).toBeNull();
    expect(extractBearerToken("Bearer")).toBeNull();
    expect(extractBearerToken("Bearer    ")).toBeNull();
    expect(extractBearerToken("Basic abc123")).toBeNull();
    expect(extractBearerToken("abc123")).toBeNull();
  });
});

describe("tokensEqual", () => {
  it("compares tokens without throwing on length mismatch", () => {
    expect(tokensEqual("secret", "secret")).toBe(true);
    expect(tokensEqual("secret", "secreT")).toBe(false);
    expect(tokensEqual("secret", "secret-longer")).toBe(false);
    expect(tokensEqual("", "secret")).toBe(false);
  });
});

describe("evaluateApiAuth", () => {
  it("allows any request when no token is configured", () => {
    expect(evaluateApiAuth({ authorization: null, accessToken: null })).toEqual({ allowed: true });
    expect(evaluateApiAuth({ authorization: "Bearer garbage", accessToken: null })).toEqual({ allowed: true });
  });

  it("allows a valid Bearer token", () => {
    expect(
      evaluateApiAuth({ authorization: "Bearer owner-secret", accessToken: "owner-secret" }),
    ).toEqual({ allowed: true });
  });

  it("denies missing, malformed and wrong tokens without leaking the secret", () => {
    const expected = "owner-secret-value";
    for (const authorization of [
      null,
      "",
      "Basic owner-secret-value",
      "Bearer wrong",
      "Bearer owner-secret-valu",
      "Bearer owner-secret-value-extra",
      "owner-secret-value",
    ]) {
      const decision = evaluateApiAuth({ authorization, accessToken: expected });
      expect(decision).toEqual({
        allowed: false,
        code: AUTH_REQUIRED_CODE,
        message: AUTH_REQUIRED_MESSAGE,
      });
      expect(AUTH_REQUIRED_CODE).toBe("auth_required");
      expect(JSON.stringify(decision)).not.toContain(expected);
    }
  });
});

describe("describeAuthConfig", () => {
  it("reports authRequired=false when the token is unset", () => {
    expect(describeAuthConfig(null, null)).toEqual({
      authRequired: false,
      authenticated: true,
    });
  });

  it("reports only booleans when the token is configured", () => {
    const expected = "owner-secret-value";
    expect(describeAuthConfig(null, expected)).toEqual({
      authRequired: true,
      authenticated: false,
    });
    expect(describeAuthConfig("Bearer wrong", expected)).toEqual({
      authRequired: true,
      authenticated: false,
    });
    expect(describeAuthConfig(`Bearer ${expected}`, expected)).toEqual({
      authRequired: true,
      authenticated: true,
    });
    expect(JSON.stringify(describeAuthConfig(`Bearer ${expected}`, expected))).not.toContain(expected);
  });
});
