import { describe, expect, it } from "vitest";
import {
  DEFAULT_OVERLAY_CONFIG,
  REFERENCE_HEIGHT,
  REFERENCE_WIDTH,
} from "../types/overlay";
import {
  buildOverlayLines,
  calculateOverlayLayout,
  formatTimestamp,
} from "./overlayLayout";

function localDate(
  year: number,
  month: number,
  day: number,
  hours = 0,
  minutes = 0,
  seconds = 0,
): Date {
  return new Date(year, month - 1, day, hours, minutes, seconds);
}

describe("default overlay configuration", () => {
  it("uses the 960x1280 reference frame and plain white text defaults", () => {
    expect(REFERENCE_WIDTH).toBe(960);
    expect(REFERENCE_HEIGHT).toBe(1280);
    expect(DEFAULT_OVERLAY_CONFIG).toEqual({
      fontFamily: "Roboto",
      fontWeight: 400,
      color: "#FFFFFF",
      fontSize: 40,
      rightMargin: 8,
      lastBaselineY: 1270,
      baselineStep: 50,
    });
  });

  it("does not define stroke, shadow, or background options", () => {
    const keys = Object.keys(DEFAULT_OVERLAY_CONFIG);

    expect(keys).not.toContain("stroke");
    expect(keys).not.toContain("strokeWidth");
    expect(keys).not.toContain("shadow");
    expect(keys).not.toContain("shadowBlur");
    expect(keys).not.toContain("backgroundColor");
    expect(keys).not.toContain("background");
  });
});

describe("formatTimestamp", () => {
  it("formats as `dd thg mm, yyyy HH:mm:ss`", () => {
    expect(formatTimestamp(localDate(2026, 12, 22, 14, 5, 9))).toBe(
      "22 thg 12, 2026 14:05:09",
    );
  });

  it("zero-pads day, month, hours, minutes, and seconds", () => {
    expect(formatTimestamp(localDate(2026, 1, 3, 4, 5, 6))).toBe(
      "03 thg 01, 2026 04:05:06",
    );
  });

  it("accepts epoch values and does not mutate the input Date", () => {
    const date = localDate(2025, 7, 9, 23, 59, 58);
    const originalTime = date.getTime();

    expect(formatTimestamp(date.getTime())).toBe(
      "09 thg 07, 2025 23:59:58",
    );
    expect(formatTimestamp(date)).toBe("09 thg 07, 2025 23:59:58");
    expect(date.getTime()).toBe(originalTime);
  });

  it("throws RangeError for invalid timestamps", () => {
    expect(() => formatTimestamp("not-a-date")).toThrow(RangeError);
    expect(() => formatTimestamp(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe("buildOverlayLines", () => {
  it("groups the formatted timestamp and three address lines", () => {
    const lines = buildOverlayLines(localDate(2026, 12, 22, 14, 5, 9), [
      "  12 Lê Lợi, Quận 1  ",
      "Phường Bến Nghé",
      "TP. Hồ Chí Minh",
    ]);

    expect(lines).toEqual([
      "22 thg 12, 2026 14:05:09",
      "12 Lê Lợi, Quận 1",
      "Phường Bến Nghé",
      "TP. Hồ Chí Minh",
    ]);
    expect(lines).toHaveLength(4);
  });

  it("keeps exactly four lines by padding missing lines and ignoring extras", () => {
    expect(buildOverlayLines(localDate(2026, 12, 22), ["Chỉ một dòng"])).toEqual([
      "22 thg 12, 2026 00:00:00",
      "Chỉ một dòng",
      "",
      "",
    ]);

    expect(
      buildOverlayLines(localDate(2026, 12, 22), [
        "Dòng 1",
        "Dòng 2",
        "Dòng 3",
        "Dòng 4 bị bỏ",
      ]),
    ).toHaveLength(4);
  });

  it("collapses line breaks inside an address field into single spaces", () => {
    expect(
      buildOverlayLines(localDate(2026, 12, 22), [
        "12 Lê Lợi,\nQuận 1",
        "Phường   Bến Nghé",
        "TP. Hồ Chí Minh",
      ]),
    ).toEqual([
      "22 thg 12, 2026 00:00:00",
      "12 Lê Lợi, Quận 1",
      "Phường Bến Nghé",
      "TP. Hồ Chí Minh",
    ]);
  });

  it("leaves the timestamp line empty when no timestamp is provided", () => {
    expect(buildOverlayLines(null, ["Dòng 1", "Dòng 2", "Dòng 3"])).toEqual([
      "",
      "Dòng 1",
      "Dòng 2",
      "Dòng 3",
    ]);
    expect(buildOverlayLines(undefined, [])).toEqual(["", "", "", ""]);
    expect(buildOverlayLines("   ", [])).toEqual(["", "", "", ""]);
  });

  it("throws for a non-empty invalid timestamp", () => {
    expect(() => buildOverlayLines("invalid", [])).toThrow(RangeError);
  });
});

describe("calculateOverlayLayout", () => {
  const lines = buildOverlayLines(localDate(2026, 12, 22, 14, 5, 9), [
    "12 Lê Lợi, Quận 1",
    "Phường Bến Nghé",
    "TP. Hồ Chí Minh",
  ]);

  it("returns the reference layout with lines stacked top-to-bottom in input order", () => {
    const layout = calculateOverlayLayout({ width: 960, height: 1280 }, lines);

    expect(layout.scale).toBe(1);
    expect(layout.fontSize).toBe(40);
    expect(layout.x).toBe(952); // 960 - 8
    expect(layout.baselineStep).toBe(50);
    expect(layout.lines.map((line) => line.text)).toEqual([
      "22 thg 12, 2026 14:05:09",
      "12 Lê Lợi, Quận 1",
      "Phường Bến Nghé",
      "TP. Hồ Chí Minh",
    ]);
    expect(layout.lines.map((line) => line.baselineY)).toEqual([
      1120, 1170, 1220, 1270,
    ]);
    expect(layout.lines.map((line) => line.x)).toEqual([952, 952, 952, 952]);
    expect(layout.lines.map((line) => line.textAlign)).toEqual([
      "right",
      "right",
      "right",
      "right",
    ]);
  });

  it("scales by naturalWidth / 960 for a 1920x2560 image", () => {
    const layout = calculateOverlayLayout({ width: 1920, height: 2560 }, lines);

    expect(layout.scale).toBe(2);
    expect(layout.fontSize).toBe(80);
    expect(layout.x).toBe(1904); // 1920 - 16
    expect(layout.baselineStep).toBe(100);
    expect(layout.lines.map((line) => line.baselineY)).toEqual([
      2240, 2340, 2440, 2540,
    ]);
    expect(layout.lines.every((line) => line.x === 1904)).toBe(true);
  });

  it("scales a smaller image and keeps every line right-aligned", () => {
    const layout = calculateOverlayLayout({ width: 480, height: 640 }, lines);

    expect(layout.scale).toBe(0.5);
    expect(layout.fontSize).toBe(20);
    expect(layout.x).toBe(476); // 480 - 4
    expect(layout.baselineStep).toBe(25);
    expect(layout.lines.map((line) => line.baselineY)).toEqual([
      560, 585, 610, 635,
    ]);
    expect(layout.lines.every((line) => line.textAlign === "right")).toBe(true);
  });

  it("anchors the bottom gap for non-3:4 images using the same width scale", () => {
    // 1280x960 (4:3 landscape): scale = 1280 / 960 = 4/3.
    const layout = calculateOverlayLayout({ width: 1280, height: 960 }, lines);
    const scale = 1280 / 960;

    expect(layout.scale).toBeCloseTo(scale);
    expect(layout.fontSize).toBeCloseTo(40 * scale);
    expect(layout.x).toBeCloseTo(1280 - 8 * scale);
    expect(layout.baselineStep).toBeCloseTo(50 * scale);

    // Bottom line (index 3, city) keeps the bottom gap (1280 - 1270) * scale
    // and stays inside the 960px-high canvas; index 0 (timestamp) is the top line.
    const bottomBaselineY = 960 - 10 * scale;
    const expectedBaselines = [0, 1, 2, 3].map(
      (index) => bottomBaselineY - (3 - index) * 50 * scale,
    );
    layout.lines.forEach((line, index) => {
      expect(line.baselineY).toBeCloseTo(expectedBaselines[index]);
      expect(line.baselineY).toBeLessThanOrEqual(960);
      expect(line.baselineY).toBeGreaterThan(0);
    });
    expect(layout.lines[0].text).toBe("22 thg 12, 2026 14:05:09");
    expect(layout.lines[3].text).toBe("TP. Hồ Chí Minh");
    expect(layout.lines[0].baselineY).toBeLessThan(layout.lines[3].baselineY);
  });

  it("applies a custom config while keeping right alignment", () => {
    const layout = calculateOverlayLayout(
      { width: 1200, height: 1600 },
      lines,
      {
        ...DEFAULT_OVERLAY_CONFIG,
        fontSize: 30,
        rightMargin: 20,
        baselineStep: 40,
      },
    );

    expect(layout.scale).toBe(1.25);
    expect(layout.fontSize).toBe(37.5);
    expect(layout.x).toBe(1175); // 1200 - 20 * 1.25
    expect(layout.baselineStep).toBe(50);
    expect(layout.lines.map((line) => line.baselineY)).toEqual([
      1437.5, 1487.5, 1537.5, 1587.5,
    ]);
    expect(layout.lines.map((line) => line.x)).toEqual([
      1175, 1175, 1175, 1175,
    ]);
    expect(layout.lines.every((line) => line.textAlign === "right")).toBe(true);
  });

  it("rejects invalid image dimensions", () => {
    expect(() =>
      calculateOverlayLayout({ width: 0, height: 1280 }, lines),
    ).toThrow(RangeError);
    expect(() =>
      calculateOverlayLayout({ width: 960, height: -1 }, lines),
    ).toThrow(RangeError);
  });
});
