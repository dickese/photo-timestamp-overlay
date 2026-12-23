import {
  ADDRESS_LINE_COUNT,
  DEFAULT_OVERLAY_CONFIG,
  OVERLAY_LINE_COUNT,
  REFERENCE_HEIGHT,
  REFERENCE_WIDTH,
  RIGHT_TEXT_ALIGN,
  type ImageDimensions,
  type OverlayConfig,
  type OverlayLayout,
  type OverlayLines,
  type TimestampInput,
} from "../types/overlay";

function padNumber(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/**
 * Formats a timestamp in local time as `dd thg mm, yyyy HH:mm:ss`.
 *
 * @throws {RangeError} When the value cannot be parsed as a valid date.
 */
export function formatTimestamp(timestamp: TimestampInput): string {
  const date =
    timestamp instanceof Date
      ? new Date(timestamp.getTime())
      : new Date(timestamp);

  if (Number.isNaN(date.getTime())) {
    throw new RangeError(
      "Invalid timestamp: expected a valid Date, date string, or epoch value.",
    );
  }

  const day = padNumber(date.getDate());
  const month = padNumber(date.getMonth() + 1);
  const year = padNumber(date.getFullYear(), 4);
  const hours = padNumber(date.getHours());
  const minutes = padNumber(date.getMinutes());
  const seconds = padNumber(date.getSeconds());

  return `${day} thg ${month}, ${year} ${hours}:${minutes}:${seconds}`;
}

function normalizeLine(value: string | undefined): string {
  // Each textarea contributes exactly one canvas line, so collapse line breaks.
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function isEmptyTimestamp(
  timestamp: TimestampInput | null | undefined,
): timestamp is null | undefined {
  return (
    timestamp === null ||
    timestamp === undefined ||
    (typeof timestamp === "string" && timestamp.trim() === "")
  );
}

/**
 * Normalizes the timestamp and collects exactly four lines in top-to-bottom
 * order: `[timestamp, house number + street, commune/ward, city]`.
 *
 * An empty timestamp produces an empty first line. Extra address lines are
 * ignored and missing address lines are padded with empty strings.
 *
 * @throws {RangeError} When a non-empty timestamp is invalid.
 */
export function buildOverlayLines(
  timestamp: TimestampInput | null | undefined,
  addressLines: readonly string[] = [],
): OverlayLines {
  const timestampLine = isEmptyTimestamp(timestamp)
    ? ""
    : formatTimestamp(timestamp);
  const addresses = Array.from({ length: ADDRESS_LINE_COUNT }, (_, index) =>
    normalizeLine(addressLines[index]),
  );

  return [timestampLine, addresses[0] ?? "", addresses[1] ?? "", addresses[2] ?? ""];
}

function assertPositiveDimension(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
}

/**
 * Computes the scaled layout for all four lines on an image of any size.
 *
 * - `scale` is always `image.width / 960`; font size, margins, and baseline
 *   step all scale by this single factor.
 * - `x` is right-aligned: `image.width - rightMargin * scale`.
 * - Lines are stacked top-to-bottom in tuple order: index 0 (timestamp) is the
 *   top line and index 3 (city) is the bottom line. The bottom line keeps the
 *   reference frame's bottom gap (`1280 - lastBaselineY`) scaled by `scale`,
 *   and each line above moves up by `baselineStep * scale`. For 3:4 images
 *   the bottom baseline equals `lastBaselineY * scale`; other aspect ratios
 *   stay inside the canvas anchored to the bottom.
 */
export function calculateOverlayLayout(
  image: ImageDimensions,
  lines: OverlayLines,
  config: Readonly<OverlayConfig> = DEFAULT_OVERLAY_CONFIG,
): OverlayLayout {
  assertPositiveDimension(image.width, "image.width");
  assertPositiveDimension(image.height, "image.height");

  const scale = image.width / REFERENCE_WIDTH;
  const x = image.width - config.rightMargin * scale;
  const fontSize = config.fontSize * scale;
  const baselineStep = config.baselineStep * scale;
  const bottomGap = (REFERENCE_HEIGHT - config.lastBaselineY) * scale;
  const bottomBaselineY = image.height - bottomGap;
  const topBaselineY = bottomBaselineY - (OVERLAY_LINE_COUNT - 1) * baselineStep;

  const lineLayouts = Array.from({ length: OVERLAY_LINE_COUNT }, (_, index) => ({
    text: lines[index] ?? "",
    x,
    baselineY: topBaselineY + index * baselineStep,
    textAlign: RIGHT_TEXT_ALIGN,
  }));

  return {
    width: image.width,
    height: image.height,
    scale,
    fontSize,
    x,
    baselineStep,
    lines: lineLayouts,
  };
}
