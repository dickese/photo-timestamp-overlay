import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeDefaultDb } from "../../../lib/sqliteDb";
import { getDefaultRepository } from "../../../lib/persistenceRepository";
import { GET as listAddresses } from "./route";
import { GET as listCompositions } from "./[id]/compositions/route";

vi.mock("next/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/server")>(), connection: async () => {},
}));
vi.mock("@/lib/apiRouteAuth", () => import("../../../lib/apiRouteAuth"));
vi.mock("@/lib/apiResponse", () => import("../../../lib/apiResponse"));
vi.mock("@/lib/persistenceRepository", () => import("../../../lib/persistenceRepository"));
vi.mock("@/lib/persistenceErrors", () => import("../../../lib/persistenceErrors"));

beforeEach(() => {
  vi.stubEnv("PHOTO_OVERLAY_DB_PATH", ":memory:");
  vi.stubEnv("PHOTO_OVERLAY_ACCESS_TOKEN", "catalog-token");
});
afterEach(() => {
  closeDefaultDb();
  vi.unstubAllEnvs();
});

const request = (path: string, authenticated = true) => new NextRequest(`http://localhost${path}`, {
  headers: authenticated ? { Authorization: "Bearer catalog-token" } : {},
});

it("finds and ranks literal Unicode text across address lines and legacy text, keeping current list parameters", async () => {
  const repo = getDefaultRepository();
  repo.createSavedAddress({ id: "a", streetLine: "64 Đường 2", wardName: "Trường Thọ", provinceName: "TPHCM", provinceCode: "79" });
  repo.createSavedAddress({ id: "b", streetLine: "2 Trường Thọ", wardName: "Phường Trường Thọ", provinceName: "Hà Nội" });
  repo.createSavedAddress({ id: "c", streetLine: "12 Example", wardName: "Ward", provinceName: "Province", legacyRegionText: "Cũ: Trường Thọ" });
  repo.createSavedAddress({ id: "d", streetLine: "Số 1 %", wardName: "Ward", provinceName: "Trường Thọ" });
  repo.db.exec("UPDATE saved_addresses SET updated_at = '2026-12-01'; UPDATE saved_addresses SET updated_at = '2026-12-02' WHERE id = 'b'");

  async function ids(q: string, extra = "") {
    const response = await listAddresses(request(`/api/addresses?q=${encodeURIComponent(q)}${extra}`));
    expect(response.status).toBe(200);
    return (await response.json()).items.map(({ id }: { id: string }) => id);
  }
  expect(await ids("  TRƯỜNG THỌ ")).toEqual(["a", "d", "b", "c"]);
  expect(await ids("trƯỜNG")).toEqual(["b", "a", "d", "c"]);
  expect(await ids("đƯỜNG 2")).toEqual(["a"]);
  expect(await ids("TPHCM")).toEqual(["a"]);
  expect(await ids("%")).toEqual(["d"]);
  expect(await ids("unmatched")).toEqual([]);
  expect(await ids("  ", "&limit=1")).toEqual(["b"]);
  expect(await ids("trường", "&provinceCode=79")).toEqual(["a"]);
  expect((await listAddresses(request("/api/addresses?q=trường", false))).status).toBe(401);
});

it("pages by descending timestamp and id without overlap, including ties over page boundaries", async () => {
  const repo = getDefaultRepository();
  const photo = repo.createOriginalPhoto({ mimeType: "image/png", sizeBytes: 10, correlationKey: "paging-photo" });
  const address = repo.createSavedAddress({ streetLine: "64 Đường 2", wardName: "Trường Thọ", provinceName: "TPHCM" });
  const unrelated = repo.createSavedAddress({ streetLine: "64 Đường 2", wardName: "Trường Thọ", provinceName: "TPHCM" });
  for (const [id, timestamp] of [["a", "2026-12-01"], ["b", "2026-12-02"], ["c", "2026-12-02"], ["d", "2026-12-02"], ["e", "2026-12-03"]]) {
    repo.createComposition({ id, photoId: photo.id, addressId: address.id, overlayTimestamp: timestamp });
  }
  repo.createComposition({ id: "other", photoId: photo.id, addressId: unrelated.id, overlayTimestamp: "2026-12-04" });
  const path = `/api/addresses/${address.id}/compositions`;
  const context = { params: Promise.resolve({ id: address.id }) };
  const getPage = async (query = "") => {
    const response = await listCompositions(request(path + query), context);
    expect(response.status).toBe(200);
    const payload = await response.json();
    return { ids: payload.items.map(({ id }: { id: string }) => id), cursor: payload.nextCursor };
  };
  const all = await getPage();
  expect(all).toEqual({ ids: ["e", "d", "c", "b", "a"], cursor: null });
  const recent = await getPage("?limit=3");
  expect(recent.ids).toEqual(all.ids.slice(0, 3));
  const first = await getPage("?limit=2");
  const second = await getPage(`?limit=2&cursor=${first.cursor}`);
  const third = await getPage(`?limit=2&cursor=${second.cursor}`);
  expect([...first.ids, ...second.ids, ...third.ids]).toEqual(all.ids);
  expect(third.cursor).toBeNull();
  expect((await listCompositions(request(`${path}?cursor=not-base64!`), context)).status).toBe(400);
  expect((await listCompositions(request(path, false), context)).status).toBe(401);
});
