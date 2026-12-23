/**
 * Pure batch timestamp generator for numbered photo folders.
 *
 * All wall-clock math is done in Asia/Ho_Chi_Minh (Vietnam, fixed UTC+7 with
 * no DST) using epoch milliseconds shifted by a constant offset. Host-local
 * Date getters (getHours, getDate, new Date(y, m, d) ...) are intentionally
 * never used, so results are identical in every host timezone.
 *
 * AC-006: randomness lives in the GAP between consecutive stamps, drawn
 * deterministically (seeded from folder number + image index + gap kind) from
 * a configurable whole-second range. Absolute minute/second values are never
 * restricted: stamps may naturally land on :00 seconds or minute multiples of
 * 5. The only allowed out-of-range gap is a rollover across a window boundary
 * or skipped Sunday, where the stamp moves to the next valid window start.
 */

/** Vietnam has used a fixed UTC+7 offset without DST since 1975. */
export const VIETNAM_TZ_OFFSET_MS = 7 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SECOND_MS = 1000;

export interface WorkWindow {
  /** Inclusive window start in Vietnam wall-clock `HH:mm`. */
  start: string;
  /** Exclusive window end in Vietnam wall-clock `HH:mm`. */
  end: string;
}

export const DEFAULT_WORK_WINDOWS: readonly WorkWindow[] = Object.freeze([
  Object.freeze({ start: "08:45", end: "11:30" }),
  Object.freeze({ start: "14:00", end: "16:30" }),
]);

/** Inclusive gap range in seconds. */
export type GapRangeSeconds = Readonly<{ min: number; max: number }>;

/** Default intra-folder gap range: 60–120 seconds (1–2 minutes). */
export const DEFAULT_INTRA_FOLDER_GAP_SECONDS: GapRangeSeconds = Object.freeze({
  min: 60,
  max: 120,
});

/** Default inter-folder gap range: 1200–1800 seconds (20–30 minutes). */
export const DEFAULT_INTER_FOLDER_GAP_SECONDS: GapRangeSeconds = Object.freeze({
  min: 1200,
  max: 1800,
});

export interface BatchFolderRequest {
  folderNumber: number;
  imageCount: number;
}

export interface BatchScheduleOptions {
  /** Start instant of the first folder (epoch ms or Date). Truncated to whole seconds. */
  start: Date | number;
  /**
   * Gap range (seconds, inclusive) between consecutive images in the same
   * folder. Defaults to 60–120s. Validation throws RangeError unless both
   * bounds are finite, min > 0, max >= min, and rounded min >= 1 second.
   */
  intraFolderGapSeconds?: GapRangeSeconds;
  /**
   * Gap range (seconds, inclusive) between the last image of a folder and the
   * first image of the next non-empty folder. Defaults to 1200–1800s. Same
   * validation as intraFolderGapSeconds.
   */
  interFolderGapSeconds?: GapRangeSeconds;
  windows?: readonly WorkWindow[];
}

export interface ScheduledFolder {
  folderNumber: number;
  timestamps: Date[];
}

interface ResolvedWindow {
  startMin: number;
  endMin: number;
}

interface ResolvedGapRange {
  /** Inclusive whole-second bounds. */
  minSec: number;
  maxSec: number;
}

interface ResolvedContext {
  startMs: number;
  intraGap: ResolvedGapRange;
  interGap: ResolvedGapRange;
  windows: ResolvedWindow[];
}

type GapKind = "intra" | "inter";

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function parseWindowTime(value: string, label: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    throw new RangeError(`Giờ không hợp lệ cho ${label}: "${value}" (cần dạng HH:mm).`);
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    throw new RangeError(`Giờ không hợp lệ cho ${label}: "${value}".`);
  }

  return hours * 60 + minutes;
}

/**
 * Parses a `YYYY-MM-DDTHH:mm[:ss]` value (e.g. from `<input type="datetime-local">`)
 * as Vietnam wall-clock time, independent of the host timezone.
 * Returns null when the value is empty or invalid.
 */
export function parseVietnamDateTimeLocal(value: string): Date | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
      value.trim(),
    );
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return new Date(wallMs - VIETNAM_TZ_OFFSET_MS);
}

/**
 * Formats an instant as a Vietnam wall-clock `YYYY-MM-DDTHH:mm:ss` value,
 * suitable for `<input type="datetime-local" step={1}>`, regardless of host TZ.
 */
export function formatVietnamDateTimeLocal(instant: Date | number): string {
  const epochMs = instant instanceof Date ? instant.getTime() : instant;
  if (!Number.isFinite(epochMs)) {
    throw new RangeError("Invalid timestamp: expected a valid Date or epoch value.");
  }

  const vn = new Date(epochMs + VIETNAM_TZ_OFFSET_MS);
  return `${pad(vn.getUTCFullYear(), 4)}-${pad(vn.getUTCMonth() + 1)}-${pad(
    vn.getUTCDate(),
  )}T${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(
    vn.getUTCSeconds(),
  )}`;
}

/**
 * Returns a Date whose host-local components equal the Vietnam wall-clock
 * components of `instant`. Schedule math never uses this; it exists only as a
 * display adapter for `formatTimestamp()` so the overlay text always shows
 * Vietnam time even when the browser runs in another timezone.
 * Safe only for daytime Vietnam stamps (08:45–16:30); arbitrary times can hit host DST-gap shifts.
 */
export function toVietnamWallClockLocalDate(instant: Date | number): Date {
  const epochMs = instant instanceof Date ? instant.getTime() : instant;
  if (!Number.isFinite(epochMs)) {
    throw new RangeError("Invalid timestamp: expected a valid Date or epoch value.");
  }

  const vn = new Date(epochMs + VIETNAM_TZ_OFFSET_MS);
  return new Date(
    vn.getUTCFullYear(),
    vn.getUTCMonth(),
    vn.getUTCDate(),
    vn.getUTCHours(),
    vn.getUTCMinutes(),
    vn.getUTCSeconds(),
  );
}

/**
 * FNV-1a over a short stable key plus a final avalanche mix so adjacent folder
 * numbers / image indexes do not correlate. Never uses Math.random or the clock.
 */
function stableHash(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Draws an inclusive whole-second gap in `[minSec, maxSec]`. The seed is
 * `${folderNumber}:${imageIndex}:${kind}` so intra and inter gaps for the same
 * folder/image index are independent and identical inputs always give the
 * same gap.
 */
function drawGapSeconds(
  folderNumber: number,
  imageIndex: number,
  kind: GapKind,
  range: ResolvedGapRange,
): number {
  const span = range.maxSec - range.minSec + 1;
  const hash = stableHash(`${folderNumber}:${imageIndex}:${kind}`);
  return range.minSec + (hash % span);
}

function resolveWindows(windows: readonly WorkWindow[]): ResolvedWindow[] {
  if (windows.length === 0) {
    throw new RangeError("Cần ít nhất một khung giờ làm việc.");
  }

  const resolved = windows.map((window, index) => {
    const label = `khung giờ ${index + 1}`;
    const startMin = parseWindowTime(window.start, `${label} (bắt đầu)`);
    const endMin = parseWindowTime(window.end, `${label} (kết thúc)`);
    if (startMin >= endMin) {
      throw new RangeError(
        `Khung giờ ${index + 1} không hợp lệ: giờ bắt đầu phải trước giờ kết thúc.`,
      );
    }
    return { startMin, endMin };
  });

  resolved.sort((a, b) => a.startMin - b.startMin);
  return resolved;
}

function resolveGapRange(
  range: GapRangeSeconds,
  label: string,
): ResolvedGapRange {
  if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) {
    throw new RangeError(`${label}: khoảng cách phải là số giây hợp lệ.`);
  }
  if (range.min <= 0) {
    throw new RangeError(
      `${label}: khoảng cách tối thiểu phải lớn hơn 0 giây.`,
    );
  }
  if (range.max < range.min) {
    throw new RangeError(
      `${label}: khoảng cách tối đa phải lớn hơn hoặc bằng tối thiểu.`,
    );
  }

  const minSec = Math.round(range.min);
  const maxSec = Math.round(range.max);
  if (minSec <= 0) {
    throw new RangeError(
      `${label}: khoảng cách tối thiểu quá nhỏ (tối thiểu 1 giây).`,
    );
  }
  if (maxSec < minSec) {
    throw new RangeError(
      `${label}: khoảng cách tối đa phải lớn hơn hoặc bằng tối thiểu.`,
    );
  }

  return { minSec, maxSec };
}

function resolveContext(options: BatchScheduleOptions): ResolvedContext {
  const startSource =
    options.start instanceof Date ? options.start.getTime() : options.start;
  if (!Number.isFinite(startSource)) {
    throw new RangeError("Thời gian bắt đầu không hợp lệ.");
  }

  return {
    startMs: Math.floor(startSource / 1000) * 1000,
    intraGap: resolveGapRange(
      options.intraFolderGapSeconds ?? DEFAULT_INTRA_FOLDER_GAP_SECONDS,
      "Khoảng cách trong folder",
    ),
    interGap: resolveGapRange(
      options.interFolderGapSeconds ?? DEFAULT_INTER_FOLDER_GAP_SECONDS,
      "Khoảng cách giữa folder",
    ),
    windows: resolveWindows(options.windows ?? DEFAULT_WORK_WINDOWS),
  };
}

/**
 * Moves an instant forward to the nearest valid moment:
 * - inside one of the configured windows on a non-Sunday (Vietnam time) -> unchanged,
 * - before a window start -> that window start,
 * - during lunch / after the last window -> next window same day or next
 *   working day's first window start (Saturday works; Sunday is skipped, so
 *   Saturday evening rolls over to Monday morning).
 */
function normalizeIntoWindow(
  candidateMs: number,
  context: ResolvedContext,
): number {
  let current = candidateMs;

  // Each iteration either returns or advances to the next day's first window;
  // a few iterations always suffice (Sunday is the only skipped weekday).
  for (let guard = 0; guard < 4000; guard += 1) {
    const vn = new Date(current + VIETNAM_TZ_OFFSET_MS);
    const dayOfWeek = vn.getUTCDay();
    const dayStart =
      Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) -
      VIETNAM_TZ_OFFSET_MS;

    if (dayOfWeek !== 0) {
      const sinceMidnight = current - dayStart;

      for (const window of context.windows) {
        const windowStartMs = window.startMin * MINUTE_MS;
        const windowEndMs = window.endMin * MINUTE_MS;

        if (sinceMidnight < windowStartMs) {
          return dayStart + windowStartMs;
        }

        if (sinceMidnight < windowEndMs) {
          return current;
        }
      }
    }

    current =
      dayStart + DAY_MS + context.windows[0].startMin * MINUTE_MS;
  }

  throw new RangeError("Không thể xếp thời gian vào khung giờ làm việc.");
}

/**
 * Generates per-image timestamps for numbered folders.
 *
 * - Folders are processed by ascending folder number.
 * - The first timestamp starts at `options.start` (truncated to whole seconds),
 *   normalized forward into the working windows / non-Sunday; it is not
 *   jittered, so a start inside a window is kept exactly (including :00).
 * - Consecutive images in the same folder add a deterministic gap drawn
 *   uniformly (inclusive whole seconds) from `intraFolderGapSeconds`.
 * - The first image of every following non-empty folder adds a deterministic
 *   gap drawn from `interFolderGapSeconds` relative to the previous stamp.
 * - Each candidate is normalized forward into the windows (skipping Sunday).
 *   If normalization moves the candidate, the stamp lands exactly on the next
 *   valid window start and the resulting gap may exceed the configured range;
 *   that cross-boundary rollover is the only allowed out-of-range gap.
 * - Stamps are strictly increasing: gaps are >= 1 second and normalization is
 *   forward-only.
 */
export function generateBatchSchedule(
  folders: readonly BatchFolderRequest[],
  options: BatchScheduleOptions,
): ScheduledFolder[] {
  const context = resolveContext(options);
  const sortedFolders = [...folders].sort(
    (a, b) => a.folderNumber - b.folderNumber,
  );

  for (const folder of sortedFolders) {
    if (
      !Number.isInteger(folder.folderNumber) ||
      !Number.isInteger(folder.imageCount) ||
      folder.imageCount < 0
    ) {
      throw new RangeError(
        "Folder number and image count must be integers (image count >= 0).",
      );
    }
  }

  const scheduled: ScheduledFolder[] = [];
  let previousMs: number | null = null;

  for (const folder of sortedFolders) {
    const timestamps: Date[] = [];

    for (let imageIndex = 0; imageIndex < folder.imageCount; imageIndex += 1) {
      let finalMs: number;

      if (previousMs === null) {
        finalMs = normalizeIntoWindow(context.startMs, context);
      } else {
        const isInterFolder = imageIndex === 0;
        const gapRange = isInterFolder ? context.interGap : context.intraGap;
        const gapSeconds = drawGapSeconds(
          folder.folderNumber,
          imageIndex,
          isInterFolder ? "inter" : "intra",
          gapRange,
        );
        finalMs = normalizeIntoWindow(
          previousMs + gapSeconds * SECOND_MS,
          context,
        );
      }

      timestamps.push(new Date(finalMs));
      previousMs = finalMs;
    }

    scheduled.push({ folderNumber: folder.folderNumber, timestamps });
  }

  return scheduled;
}
