import { afterEach, describe, expect, it, vi } from "vitest";
import { loadLinkedComposition } from "./compositionCatalog";

afterEach(() => vi.unstubAllGlobals());

const composition = { id: "composition-1", addressId: "address-1" };
const address = { id: "address-1" };
const detail = "/api/compositions/composition-1";
const relatedAddress = "/api/addresses/address-1";

function mockResponses(...responses: Response[]) {
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("loadLinkedComposition", () => {
  it("skips detail and address requests when there is no ID", async () => {
    const fetch = mockResponses();
    await expect(loadLinkedComposition(null)).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("treats a not_found from the requested composition as a missing link", async () => {
    const fetch = mockResponses(Response.json({ error: { code: "not_found" } }, { status: 404 }));
    await expect(loadLinkedComposition(composition.id)).resolves.toBeNull();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([detail]);
  });

  it("loads the composition and its related address when both exist", async () => {
    const fetch = mockResponses(Response.json({ composition }), Response.json({ address }));
    const { signal } = new AbortController();
    await expect(loadLinkedComposition(composition.id, signal)).resolves.toEqual({ composition, address });
    expect(fetch.mock.calls.map(([path, init]) => [path, init.signal])).toEqual([[detail, signal], [relatedAddress, signal]]);
  });

  it("preserves not_found from the related address", async () => {
    mockResponses(Response.json({ composition }), Response.json({ error: { code: "not_found" } }, { status: 404 }));
    await expect(loadLinkedComposition(composition.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("preserves transient composition API failures", async () => {
    mockResponses(Response.json({ error: { code: "transient_network" } }, { status: 503 }));
    await expect(loadLinkedComposition(composition.id)).rejects.toMatchObject({ code: "transient_network" });
  });
});
