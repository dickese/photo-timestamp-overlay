import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = process.cwd();

function collectRouteFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collectRouteFiles(full));
    else if (entry === "route.ts") files.push(full);
  }
  return files;
}

const routeFiles = collectRouteFiles(join(projectRoot, "src", "app", "api"));

describe("API route auth coverage", () => {
  it("finds all /api route handlers", () => {
    expect(routeFiles.length).toBeGreaterThanOrEqual(12);
  });

  it("guards every exported HTTP method in every /api route with authorizeApiRequest", () => {
    const missing: string[] = [];
    for (const file of routeFiles) {
      const source = readFileSync(file, "utf8");
      const handlers = source.match(/export async function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g) ?? [];
      const guards = source.match(/authorizeApiRequest\(/g) ?? [];
      if (handlers.length === 0 || guards.length !== handlers.length) {
        missing.push(`${file}: ${handlers.length} handlers, ${guards.length} guards`);
      }
      expect(source).toMatch(/const denied = authorizeApiRequest\(request\);\s*\n\s*if \(denied\) return denied;/);
    }
    expect(missing).toEqual([]);
  });

  it("does not use proxy/middleware (would buffer and truncate >10MB request bodies)", () => {
    for (const candidate of [
      "proxy.ts",
      "proxy.js",
      "src/proxy.ts",
      "src/proxy.js",
      "middleware.ts",
      "middleware.js",
      "src/middleware.ts",
      "src/middleware.js",
    ]) {
      expect(existsSync(join(projectRoot, candidate))).toBe(false);
    }
    expect(existsSync(join(projectRoot, "src", "app", "api", "config", "route.ts"))).toBe(true);
  });
});
