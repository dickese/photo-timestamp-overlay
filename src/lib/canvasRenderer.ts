import {
  DEFAULT_OVERLAY_CONFIG,
  type OverlayConfig,
  type OverlayLayout,
  type TimestampInput,
} from "../types/overlay";
import {
  buildOverlayLines,
  calculateOverlayLayout,
} from "./overlayLayout";

export const JPEG_MIME_TYPE = "image/jpeg";
export const PNG_MIME_TYPE = "image/png";
/** High-quality JPEG export (0-1). */
export const JPEG_QUALITY = 0.95;

/**
 * Builds the canvas `font` shorthand, e.g. `400 40px "Roboto", Arial, sans-serif`.
 */
export function buildCanvasFont(
  fontSize: number,
  config: Readonly<OverlayConfig> = DEFAULT_OVERLAY_CONFIG,
): string {
  return `${config.fontWeight} ${fontSize}px "${config.fontFamily}", Arial, sans-serif`;
}

/**
 * Draws the original image at its natural size onto the canvas, then renders
 * the four overlay lines using the pure layout calculation.
 *
 * Browser-only: call from a Client Component or an event handler.
 *
 * @returns The layout that was applied, including the final canvas dimensions.
 */
export function renderPhotoOverlay(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  timestamp: TimestampInput | null | undefined,
  addressLines: readonly string[],
  config: Readonly<OverlayConfig> = DEFAULT_OVERLAY_CONFIG,
): OverlayLayout {
  const width = image.naturalWidth;
  const height = image.naturalHeight;

  if (width <= 0 || height <= 0) {
    throw new Error("Image has no natural dimensions (not loaded or invalid).");
  }

  const lines = buildOverlayLines(timestamp, addressLines);
  const layout = calculateOverlayLayout({ width, height }, lines, config);

  // Setting the canvas size also clears it and resets the 2D context state.
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Canvas 2D context is not available in this browser.");
  }

  context.drawImage(image, 0, 0, width, height);

  context.save();
  context.font = buildCanvasFont(layout.fontSize, config);
  context.fillStyle = config.color;
  context.textBaseline = "alphabetic";

  for (const line of layout.lines) {
    if (line.text === "") {
      continue;
    }

    context.textAlign = line.textAlign;
    context.fillText(line.text, line.x, line.baselineY);
  }

  context.restore();

  return layout;
}

/**
 * Encodes the current canvas contents as a high-quality JPEG blob.
 * Rejects when the browser cannot produce a blob.
 */
export function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality: number = JPEG_QUALITY,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }

        reject(new Error("Canvas could not be encoded as JPEG."));
      },
      JPEG_MIME_TYPE,
      Math.min(1, Math.max(0, quality)),
    );
  });
}

/**
 * Encodes the current canvas contents as a lossless PNG blob (used for the
 * clipboard). Rejects when the browser cannot produce a blob.
 */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
        return;
      }

      reject(new Error("Canvas could not be encoded as PNG."));
    }, PNG_MIME_TYPE);
  });
}
