import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { authorizeApiRequest } from "../../../lib/apiRouteAuth";
import { closeDefaultDb } from "../../../lib/sqliteDb";
import { GET } from "./route";

vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(), connection: async () => {},
}));
vi.mock("@/lib/apiAuth", () => import("../../../lib/apiAuth"));
vi.mock("@/lib/apiRouteAuth", () => import("../../../lib/apiRouteAuth"));
vi.mock("@/lib/databaseConfig", () => import("../../../lib/databaseConfig"));

it("confirms the configured smoke target without initializing a zero-byte DB, including with auth disabled", async () => {
  const directory = mkdtempSync(join(tmpdir(), "photo-config-"));
  const dbPath = join(directory, "empty.sqlite");
  writeFileSync(dbPath, "");
  const probe = (proof: string) => new Request("http://localhost/api/config", {
    headers: { "X-Photo-Overlay-Smoke-Target": proof },
  });
  try {
    vi.stubEnv("PHOTO_OVERLAY_DB_PATH", dbPath);
    vi.stubEnv("PHOTO_OVERLAY_SMOKE_DB_PATH", dbPath);
    vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "fake");
    vi.stubEnv("PHOTO_OVERLAY_ACCESS_TOKEN", undefined);
    expect(authorizeApiRequest(new Request("http://localhost/api/sessions"))).toBeNull();
    expect(statSync(dbPath).size).toBe(0);
    expect(await (await GET(probe("wrong"))).json()).not.toHaveProperty("smokeTargetConfirmed");
    const proof = createHash("sha256").update(realpathSync(dbPath)).digest("hex");
    const payload = await (await GET(probe(proof))).json();
    expect(statSync(dbPath).size).toBe(0);
    expect(readdirSync(directory)).toEqual(["empty.sqlite"]);
    expect(payload).toEqual({ authRequired: false, authenticated: true, dbPath, driveMode: "fake", smokeTargetConfirmed: true });
  } finally {
    closeDefaultDb();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["missing Bearer", "wrong database"] as const)("leaves empty SQLite files untouched on a probe with %s", async (scenario) => {
  const directory = mkdtempSync(join(tmpdir(), "photo-config-negative-"));
  const dbPath = join(directory, "server.sqlite");
  const smokePath = scenario === "wrong database" ? join(directory, "smoke.sqlite") : dbPath;
  writeFileSync(dbPath, "");
  writeFileSync(smokePath, "");
  try {
    vi.stubEnv("PHOTO_OVERLAY_DB_PATH", dbPath);
    vi.stubEnv("PHOTO_OVERLAY_SMOKE_DB_PATH", smokePath);
    vi.stubEnv("PHOTO_OVERLAY_DRIVE_MODE", "fake");
    vi.stubEnv("PHOTO_OVERLAY_ACCESS_TOKEN", "test-owner-token");
    const headers = new Headers({ "X-Photo-Overlay-Smoke-Target": createHash("sha256").update(realpathSync(smokePath)).digest("hex") });
    if (scenario === "wrong database") headers.set("Authorization", "Bearer test-owner-token");
    const response = await GET(new Request("http://localhost/api/config", { headers }));
    const payload = await response.json();
    expect(response.status).toBe(scenario === "missing Bearer" ? 401 : 200);
    if (scenario === "missing Bearer") expect(payload.error.code).toBe("auth_required");
    expect(payload).not.toHaveProperty("smokeTargetConfirmed");
    expect(statSync(dbPath).size).toBe(0);
    expect(statSync(smokePath).size).toBe(0);
    expect(readdirSync(directory).sort()).toEqual(scenario === "wrong database" ? ["server.sqlite", "smoke.sqlite"] : ["server.sqlite"]);
  } finally {
    closeDefaultDb();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
