import { describe, expect, it } from "vitest";
import {
  BROWSER_LOCAL,
  MULTI_PHOTO_QUEUE,
  NUMBERED_FOLDER_BATCH,
  getCapabilitySummary,
} from "./capabilitySummary";

describe("capabilitySummary copy", () => {
  it("MULTI_PHOTO_QUEUE describes multi-photo queue support", () => {
    expect(MULTI_PHOTO_QUEUE).toBe("Xử lý nhiều ảnh theo thứ tự");
  });

  it("NUMBERED_FOLDER_BATCH describes numbered-folder batch support", () => {
    expect(NUMBERED_FOLDER_BATCH).toBe("Xử lý thư mục số theo STT");
  });

  it("BROWSER_LOCAL describes browser-local processing", () => {
    expect(BROWSER_LOCAL).toBe("Tất cả xử lý xảy ra bên trong trình duyệt");
  });

  it("getCapabilitySummary returns the three lines joined by newlines", () => {
    const summary = getCapabilitySummary();

    expect(summary).toContain(MULTI_PHOTO_QUEUE);
    expect(summary).toContain(NUMBERED_FOLDER_BATCH);
    expect(summary).toContain(BROWSER_LOCAL);
    expect(summary).toHaveLength(
      MULTI_PHOTO_QUEUE.length +
        NUMBERED_FOLDER_BATCH.length +
        BROWSER_LOCAL.length +
        2 /* newlines */
    );
  });
});
