/**
 * Shared types and defaults for the overlay feature.
 *
 * The default layout is designed against a 960x1280 reference frame.
 * All style values in `OverlayConfig` are expressed in that reference space
 * and scaled uniformly by `naturalWidth / REFERENCE_WIDTH` at render time.
 */

export const REFERENCE_WIDTH = 960;
export const REFERENCE_HEIGHT = 1280;

export const ADDRESS_LINE_COUNT = 3;
export const OVERLAY_LINE_COUNT = 1 + ADDRESS_LINE_COUNT;

export const RIGHT_TEXT_ALIGN = "right" as const;

export type RightTextAlign = typeof RIGHT_TEXT_ALIGN;

/** Any value accepted by the JavaScript `Date` constructor. */
export type TimestampInput = Date | string | number;

/** Exactly four lines in top-to-bottom order: time, house number + street, commune/ward, city. */
export type OverlayLines = readonly [string, string, string, string];

export interface OverlayConfig {
  fontFamily: string;
  fontWeight: number;
  color: string;
  fontSize: number;
  rightMargin: number;
  /** Baseline of the bottom line (index 3, city) in the reference frame. */
  lastBaselineY: number;
  /** Distance between consecutive baselines, moving upward from the bottom line. */
  baselineStep: number;
}

/**
 * Plain white text only: there is intentionally no stroke, shadow, or
 * background box in this demo.
 */
export const DEFAULT_OVERLAY_CONFIG: Readonly<OverlayConfig> = Object.freeze({
  fontFamily: "Roboto",
  fontWeight: 400,
  color: "#FFFFFF",
  fontSize: 40,
  rightMargin: 8,
  lastBaselineY: 1270,
  baselineStep: 50,
});

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface OverlayLineLayout {
  text: string;
  /** Right edge of the text box, in pixels on the output image. */
  x: number;
  /** Alphabetic baseline, in pixels from the top of the output image. */
  baselineY: number;
  textAlign: RightTextAlign;
}

export interface OverlayLayout {
  /** Output image size in pixels. */
  width: number;
  height: number;
  /** Uniform scale factor: `width / REFERENCE_WIDTH`. */
  scale: number;
  /** Scaled font size in output pixels. */
  fontSize: number;
  /** Shared right-aligned anchor for every line, in output pixels. */
  x: number;
  /** Scaled distance between consecutive baselines, in output pixels. */
  baselineStep: number;
  /** Ordered top-to-bottom: timestamp, house number + street, commune/ward, city. */
  lines: readonly OverlayLineLayout[];
}
