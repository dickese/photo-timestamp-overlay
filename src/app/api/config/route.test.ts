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
