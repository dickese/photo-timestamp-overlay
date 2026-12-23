import { describe, expect, it } from "vitest";
import {
  DEFAULT_INTER_FOLDER_GAP_SECONDS,
  DEFAULT_INTRA_FOLDER_GAP_SECONDS,
  DEFAULT_WORK_WINDOWS,
  formatVietnamDateTimeLocal,
  generateBatchSchedule,
  parseVietnamDateTimeLocal,
  toVietnamWallClockLocalDate,
  VIETNAM_TZ_OFFSET_MS,
} from "./batchSchedule";
import { formatTimestamp } from "./overlayLayout";

const SECOND_MS = 1000;

/** Builds the instant whose Vietnam wall-clock time is the given components. */
function vnDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
): Date {
  return new Date(
    Date.UTC(year, month - 1, day, hour, minute, second) -
      VIETNAM_TZ_OFFSET_MS,
  );
}

function vnParts(date: Date) {
  const vn = new Date(date.getTime() + VIETNAM_TZ_OFFSET_MS);
  const hours = vn.getUTCHours();
  const minutes = vn.getUTCMinutes();
  return {
    year: vn.getUTCFullYear(),
    month: vn.getUTCMonth() + 1,
    day: vn.getUTCDate(),
    weekday: vn.getUTCDay(),
    hours,
    minutes,
    seconds: vn.getUTCSeconds(),
    milliseconds: vn.getUTCMilliseconds(),
    minutesOfDay: hours * 60 + minutes,
  };
}

function inDefaultWindow(date: Date): boolean {
  const { minutesOfDay } = vnParts(date);
  return (
    (minutesOfDay >= 8 * 60 + 45 && minutesOfDay < 11 * 60 + 30) ||
    (minutesOfDay >= 14 * 60 && minutesOfDay < 16 * 60 + 30)
  );
}

function isDefaultWindowStart(date: Date): boolean {
  const parts = vnParts(date);
  return (
    parts.seconds === 0 &&
    parts.milliseconds === 0 &&
    (parts.minutesOfDay === 8 * 60 + 45 || parts.minutesOfDay === 14 * 60)
  );
}

/** AC-003 validity: never Sunday in Vietnam, always inside the default windows. */
function expectValidStamp(date: Date): void {
  const parts = vnParts(date);
  expect(parts.weekday).not.toBe(0);
  expect(inDefaultWindow(date)).toBe(true);
  expect(parts.milliseconds).toBe(0);
}

function vnTime(date: Date): string {
  return formatVietnamDateTimeLocal(date).slice(11);
}

describe("Vietnam wall-clock helpers", () => {
  it("parses and formats datetime-local values as Asia/Ho_Chi_Minh regardless of host TZ", () => {
    const parsed = parseVietnamDateTimeLocal("2026-01-05T08:45:00");

    expect(parsed?.getTime()).toBe(vnDate(2026, 1, 5, 8, 45, 0).getTime());
    expect(vnDate(2026, 1, 5, 8, 45, 0).getTime()).toBe(
      Date.UTC(2026, 0, 5, 1, 45, 0),
    );
    expect(formatVietnamDateTimeLocal(vnDate(2026, 1, 5, 8, 45, 9))).toBe(
      "2026-01-05T08:45:09",
    );
    // 2026-01-04T20:00:00Z is already 2026-01-05 03:00 in Vietnam.
    expect(formatVietnamDateTimeLocal(Date.UTC(2026, 0, 4, 20, 0, 0))).toBe(
      "2026-01-05T03:00:00",
    );
    expect(parseVietnamDateTimeLocal("2026-01-05T08:45")?.getTime()).toBe(
      vnDate(2026, 1, 5, 8, 45, 0).getTime(),
    );
  });

  it("renders overlay timestamps in Vietnam wall-clock time on any host TZ", () => {
    const instant = vnDate(2026, 1, 5, 8, 46, 23);
    const displayDate = toVietnamWallClockLocalDate(instant);

    expect(formatTimestamp(displayDate)).toBe("05 thg 01, 2026 08:46:23");

    const evening = parseVietnamDateTimeLocal("2026-01-10T16:29:53");
    expect(evening).not.toBeNull();
    if (evening) {
      expect(formatTimestamp(toVietnamWallClockLocalDate(evening))).toBe(
        "10 thg 01, 2026 16:29:53",
      );
    }
  });

  it("rejects invalid or empty datetime-local values", () => {
    expect(parseVietnamDateTimeLocal("")).toBeNull();
    expect(parseVietnamDateTimeLocal("not-a-date")).toBeNull();
    expect(parseVietnamDateTimeLocal("2026-02-30T08:45:00")).toBeNull();
    expect(parseVietnamDateTimeLocal("2026-01-05T24:00:00")).toBeNull();
    expect(parseVietnamDateTimeLocal("2026-01-05T08:60:00")).toBeNull();
  });
});

describe("generateBatchSchedule", () => {
  it("exposes the default windows and gap ranges", () => {
    expect(DEFAULT_WORK_WINDOWS).toEqual([
      { start: "08:45", end: "11:30" },
      { start: "14:00", end: "16:30" },
    ]);
    expect(DEFAULT_INTRA_FOLDER_GAP_SECONDS).toEqual({ min: 60, max: 120 });
    expect(DEFAULT_INTER_FOLDER_GAP_SECONDS).toEqual({ min: 1200, max: 1800 });
  });

  it("keeps the first stamp at the normalized start without any jitter", () => {
    const inWindowStart = vnDate(2026, 1, 5, 8, 45, 0);
    const roundStart = vnDate(2026, 1, 5, 9, 0, 0);

    const fromWindowStart = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 1 }],
      { start: inWindowStart },
    );
    expect(fromWindowStart[0].timestamps[0].getTime()).toBe(
      inWindowStart.getTime(),
    );
    expect(vnTime(fromWindowStart[0].timestamps[0])).toBe("08:45:00");

    // Round minute/second values are allowed and preserved exactly.
    const fromRound = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 1 }],
      { start: roundStart },
    );
    expect(fromRound[0].timestamps[0].getTime()).toBe(roundStart.getTime());
    expect(vnTime(fromRound[0].timestamps[0])).toBe("09:00:00");

    // Sub-second start is truncated to whole seconds.
    const withMillis = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 1 }],
      { start: new Date(roundStart.getTime() + 789) },
    );
    expect(withMillis[0].timestamps[0].getTime()).toBe(roundStart.getTime());

    const beforeWindow = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 1 }],
      { start: vnDate(2026, 1, 5, 7, 0, 0) },
    );
    expect(vnTime(beforeWindow[0].timestamps[0])).toBe("08:45:00");
    expect(beforeWindow[0].timestamps[0].getTime()).toBe(
      inWindowStart.getTime(),
    );

    const lunch = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 1 }],
      { start: vnDate(2026, 1, 5, 12, 0, 0) },
    );
    expect(vnTime(lunch[0].timestamps[0])).toBe("14:00:00");

    // Window end is exclusive, so starting exactly at 11:30 moves to 14:00.
    const atEnd = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 1 }],
      { start: vnDate(2026, 1, 5, 11, 30, 0) },
    );
    expect(vnTime(atEnd[0].timestamps[0])).toBe("14:00:00");
  });

  it("draws intra gaps in 60-120s and inter gaps in 1200-1800s within windows", () => {
    const schedule = generateBatchSchedule(
      [
        { folderNumber: 1, imageCount: 3 },
        { folderNumber: 2, imageCount: 2 },
      ],
      { start: vnDate(2026, 1, 5, 8, 45, 0) },
    );

    expect(schedule.map((folder) => folder.folderNumber)).toEqual([1, 2]);
    expect(schedule[0].timestamps).toHaveLength(3);
    expect(schedule[1].timestamps).toHaveLength(2);

    const [first, second, third] = schedule[0].timestamps;
    const [nextFirst, nextSecond] = schedule[1].timestamps;

    expect(vnTime(first)).toBe("08:45:00");

    const intra1 = second.getTime() - first.getTime();
    const intra2 = third.getTime() - second.getTime();
    const inter = nextFirst.getTime() - third.getTime();
    const nextIntra = nextSecond.getTime() - nextFirst.getTime();

    for (const gap of [intra1, intra2, nextIntra]) {
      expect(gap % SECOND_MS).toBe(0);
      expect(gap).toBeGreaterThanOrEqual(60 * SECOND_MS);
      expect(gap).toBeLessThanOrEqual(120 * SECOND_MS);
    }
    expect(inter % SECOND_MS).toBe(0);
    expect(inter).toBeGreaterThanOrEqual(1200 * SECOND_MS);
    expect(inter).toBeLessThanOrEqual(1800 * SECOND_MS);

    for (const timestamp of [...schedule[0].timestamps, ...schedule[1].timestamps]) {
      expectValidStamp(timestamp);
    }
  });

  it("orders folders by ascending folder number and is deterministic for reversed input", () => {
    const folders = [
      { folderNumber: 10, imageCount: 2 },
      { folderNumber: 2, imageCount: 2 },
      { folderNumber: 1, imageCount: 2 },
    ];
    const options = { start: vnDate(2026, 1, 5, 8, 45, 0) };

    const schedule = generateBatchSchedule(folders, options);
    const reversed = generateBatchSchedule([...folders].reverse(), options);

    expect(schedule.map((folder) => folder.folderNumber)).toEqual([1, 2, 10]);
    expect(reversed).toEqual(schedule);

    const flat = schedule.flatMap((folder) => folder.timestamps);
    for (let index = 1; index < flat.length; index += 1) {
      expect(flat[index].getTime()).toBeGreaterThan(flat[index - 1].getTime());
    }
  });

  it("rolls a lunch-time candidate to the afternoon window start exactly at 14:00:00", () => {
    const schedule = generateBatchSchedule([{ folderNumber: 1, imageCount: 4 }], {
      start: vnDate(2026, 1, 5, 11, 29, 0),
    });
    const timestamps = schedule[0].timestamps;

    expect(vnTime(timestamps[0])).toBe("11:29:00");
    // Any intra gap is >= 60s, so the candidate reaches 11:30:00 or later and
    // is moved to the afternoon window start exactly.
    expect(timestamps[1].getTime()).toBe(
      vnDate(2026, 1, 5, 14, 0, 0).getTime(),
    );
    expect(vnParts(timestamps[1]).day).toBe(5);

    const boundaryGap = timestamps[1].getTime() - timestamps[0].getTime();
    expect(boundaryGap).toBeGreaterThan(1800 * SECOND_MS);

    for (let index = 2; index < timestamps.length; index += 1) {
      const gap = timestamps[index].getTime() - timestamps[index - 1].getTime();
      expect(gap).toBeGreaterThanOrEqual(60 * SECOND_MS);
      expect(gap).toBeLessThanOrEqual(120 * SECOND_MS);
    }

    for (const timestamp of timestamps) {
      expectValidStamp(timestamp);
    }
  });

  it("rolls an evening candidate to the next working day's morning window exactly at 08:45:00", () => {
    const schedule = generateBatchSchedule([{ folderNumber: 1, imageCount: 4 }], {
      start: vnDate(2026, 1, 5, 16, 29, 30), // Monday
    });
    const timestamps = schedule[0].timestamps;

    expect(vnTime(timestamps[0])).toBe("16:29:30");
    // Candidate >= 16:30:30 is outside Monday's windows -> Tuesday 08:45:00.
    expect(timestamps[1].getTime()).toBe(
      vnDate(2026, 1, 6, 8, 45, 0).getTime(),
    );
    expect(vnParts(timestamps[1])).toMatchObject({
      day: 6,
      weekday: 2,
      hours: 8,
      minutes: 45,
      seconds: 0,
    });

    const boundaryGap = timestamps[1].getTime() - timestamps[0].getTime();
    expect(boundaryGap).toBeGreaterThan(1800 * SECOND_MS);

    for (let index = 2; index < timestamps.length; index += 1) {
      const gap = timestamps[index].getTime() - timestamps[index - 1].getTime();
      expect(gap).toBeGreaterThanOrEqual(60 * SECOND_MS);
      expect(gap).toBeLessThanOrEqual(120 * SECOND_MS);
    }

    for (const timestamp of timestamps) {
      expectValidStamp(timestamp);
    }
  });

  it("treats Saturday as a working day", () => {
    const saturday = vnDate(2026, 1, 10, 10, 0, 0);
    expect(vnParts(saturday).weekday).toBe(6);

    const schedule = generateBatchSchedule([{ folderNumber: 1, imageCount: 3 }], {
      start: saturday,
    });

    expect(vnTime(schedule[0].timestamps[0])).toBe("10:00:00");
    for (const timestamp of schedule[0].timestamps) {
      expect(vnParts(timestamp).weekday).toBe(6);
      expect(vnParts(timestamp).day).toBe(10);
      expectValidStamp(timestamp);
    }
    for (let index = 1; index < schedule[0].timestamps.length; index += 1) {
      const gap =
        schedule[0].timestamps[index].getTime() -
        schedule[0].timestamps[index - 1].getTime();
      expect(gap).toBeGreaterThanOrEqual(60 * SECOND_MS);
      expect(gap).toBeLessThanOrEqual(120 * SECOND_MS);
    }
  });

  it("skips Sunday: Saturday evening rolls over to Monday morning at 08:45:00", () => {
    const saturdayEvening = vnDate(2026, 1, 10, 16, 29, 30);
    expect(vnParts(saturdayEvening).weekday).toBe(6);

    const schedule = generateBatchSchedule([{ folderNumber: 1, imageCount: 4 }], {
      start: saturdayEvening,
    });
    const timestamps = schedule[0].timestamps;
    const saturdayStamps = timestamps.filter((d) => vnParts(d).weekday === 6);
    const mondayStamps = timestamps.filter((d) => vnParts(d).weekday === 1);

    expect(saturdayStamps).toHaveLength(1);
    expect(mondayStamps).toHaveLength(3);
    expect(timestamps.some((d) => vnParts(d).weekday === 0)).toBe(false);
    expect(mondayStamps[0].getTime()).toBe(
      vnDate(2026, 1, 12, 8, 45, 0).getTime(),
    );
    expect(timestamps[1].getTime() - timestamps[0].getTime()).toBeGreaterThan(
      1800 * SECOND_MS,
    );

    for (const timestamp of timestamps) {
      expectValidStamp(timestamp);
    }
    for (let index = 2; index < timestamps.length; index += 1) {
      const gap = timestamps[index].getTime() - timestamps[index - 1].getTime();
      expect(gap).toBeGreaterThanOrEqual(60 * SECOND_MS);
      expect(gap).toBeLessThanOrEqual(120 * SECOND_MS);
    }
  });

  it("moves a Sunday start to Monday morning exactly at 08:45:00", () => {
    const sunday = vnDate(2026, 1, 11, 9, 0, 0);
    expect(vnParts(sunday).weekday).toBe(0);

    const schedule = generateBatchSchedule([{ folderNumber: 1, imageCount: 4 }], {
      start: sunday,
    });

    expect(schedule[0].timestamps[0].getTime()).toBe(
      vnDate(2026, 1, 12, 8, 45, 0).getTime(),
    );
    for (const timestamp of schedule[0].timestamps) {
      expect(vnParts(timestamp).weekday).toBe(1);
      expect(vnParts(timestamp).day).toBe(12);
      expectValidStamp(timestamp);
    }
  });

  it("keeps cross-boundary gaps as the only out-of-range exception", () => {
    const schedule = generateBatchSchedule([{ folderNumber: 1, imageCount: 3 }], {
      start: vnDate(2026, 1, 5, 11, 29, 30),
      intraFolderGapSeconds: { min: 60, max: 60 },
    });
    const timestamps = schedule[0].timestamps;

    expect(timestamps.map(vnTime)).toEqual([
      "11:29:30",
      "14:00:00",
      "14:01:00",
    ]);
    expect(timestamps[1].getTime() - timestamps[0].getTime()).toBe(
      9030 * SECOND_MS, // 2h30m30s across the lunch break, > 120s range
    );
    expect(timestamps[2].getTime() - timestamps[1].getTime()).toBe(
      60 * SECOND_MS,
    );
    for (const timestamp of timestamps) {
      expectValidStamp(timestamp);
    }
  });

  it("allows naturally round minutes and :00 seconds for absolute stamps", () => {
    const schedule = generateBatchSchedule(
      [
        { folderNumber: 1, imageCount: 4 },
        { folderNumber: 2, imageCount: 2 },
      ],
      {
        start: vnDate(2026, 1, 5, 9, 0, 0),
        intraFolderGapSeconds: { min: 60, max: 60 },
        interFolderGapSeconds: { min: 1200, max: 1200 },
      },
    );

    expect(schedule[0].timestamps.map(vnTime)).toEqual([
      "09:00:00",
      "09:01:00",
      "09:02:00",
      "09:03:00",
    ]);
    expect(schedule[1].timestamps.map(vnTime)).toEqual([
      "09:23:00",
      "09:24:00",
    ]);

    // 09:00:00 has both a multiple-of-5 minute and :00 seconds; it is kept.
    const first = vnParts(schedule[0].timestamps[0]);
    expect(first.minutes % 5).toBe(0);
    expect(first.seconds).toBe(0);

    // Fixed 300s (5 min) steps also land on multiples of 5 naturally.
    const fiveMinuteSteps = generateBatchSchedule(
      [{ folderNumber: 1, imageCount: 3 }],
      {
        start: vnDate(2026, 1, 5, 9, 0, 0),
        intraFolderGapSeconds: { min: 300, max: 300 },
      },
    );
    expect(fiveMinuteSteps[0].timestamps.map(vnTime)).toEqual([
      "09:00:00",
      "09:05:00",
      "09:10:00",
    ]);
  });

  it("bounds and spreads gaps over a 200-stamp run, strictly increasing and deterministic", () => {
    const folders = Array.from({ length: 40 }, (_, index) => ({
      folderNumber: index + 1,
      imageCount: 5,
    }));
    const options = {
      start: vnDate(2026, 1, 5, 8, 45, 0),
      intraFolderGapSeconds: { min: 60, max: 120 },
      interFolderGapSeconds: { min: 1200, max: 1800 },
    };

    const schedule = generateBatchSchedule(folders, options);
    const rerun = generateBatchSchedule(folders, options);
    const reversed = generateBatchSchedule([...folders].reverse(), options);

    expect(rerun).toEqual(schedule);
    expect(reversed).toEqual(schedule);

    const flat = schedule.flatMap((folder) => folder.timestamps);
    expect(flat).toHaveLength(200);

    const intraGaps: number[] = [];
    const interGaps: number[] = [];
    let boundaryGaps = 0;
    let previous: Date | null = null;

    for (const folder of schedule) {
      for (let imageIndex = 0; imageIndex < folder.timestamps.length; imageIndex += 1) {
        const current = folder.timestamps[imageIndex];
        expectValidStamp(current);

        if (previous !== null) {
          const kind = imageIndex === 0 ? "inter" : "intra";
          const minSec = kind === "inter" ? 1200 : 60;
          const maxSec = kind === "inter" ? 1800 : 120;
          const diffMs = current.getTime() - previous.getTime();

          expect(diffMs).toBeGreaterThan(0);
          expect(diffMs % SECOND_MS).toBe(0);
          const gapSec = diffMs / SECOND_MS;

          if (gapSec >= minSec && gapSec <= maxSec) {
            (kind === "inter" ? interGaps : intraGaps).push(gapSec);
          } else {
            // Only a rollover to the next valid window start may exceed max;
            // normalization is forward-only so gaps can never be below min.
            expect(gapSec).toBeGreaterThan(maxSec);
            expect(isDefaultWindowStart(current)).toBe(true);
            boundaryGaps += 1;
          }
        }

        previous = current;
      }
    }

    expect(boundaryGaps).toBeGreaterThan(0);
    expect(intraGaps.length).toBeGreaterThan(100);
    expect(interGaps.length).toBeGreaterThan(15);

    for (const gap of intraGaps) {
      expect(gap).toBeGreaterThanOrEqual(60);
      expect(gap).toBeLessThanOrEqual(120);
    }
    for (const gap of interGaps) {
      expect(gap).toBeGreaterThanOrEqual(1200);
      expect(gap).toBeLessThanOrEqual(1800);
    }

    const distinctIntra = new Set(intraGaps);
    const distinctInter = new Set(interGaps);
    expect(distinctIntra.size).toBeGreaterThan(30);
    expect(distinctInter.size).toBeGreaterThan(20);
    expect(Math.max(...intraGaps)).toBeGreaterThan(Math.min(...intraGaps));
    expect(Math.max(...interGaps)).toBeGreaterThan(Math.min(...interGaps));
    // Not degenerate to a single fixed step.
    expect(distinctIntra.size).toBeGreaterThan(1);
    expect(distinctInter.size).toBeGreaterThan(1);
  });

  it("supports configurable fixed and variable ranges and custom windows", () => {
    const fixed = generateBatchSchedule(
      [
        { folderNumber: 1, imageCount: 4 },
        { folderNumber: 2, imageCount: 2 },
      ],
      {
        start: vnDate(2026, 1, 5, 9, 0, 0),
        intraFolderGapSeconds: { min: 600, max: 600 },
        interFolderGapSeconds: { min: 900, max: 900 },
        windows: [{ start: "09:00", end: "10:00" }],
      },
    );

    expect(fixed[0].timestamps.map(vnTime)).toEqual([
      "09:00:00",
      "09:10:00",
      "09:20:00",
      "09:30:00",
    ]);
    expect(fixed[1].timestamps.map(vnTime)).toEqual(["09:45:00", "09:55:00"]);

    // A candidate past the custom 10:00 end rolls to the next valid day's
    // 09:00 window start; only the boundary gap exceeds the configured range.
    const rollover = generateBatchSchedule(
      [
        { folderNumber: 1, imageCount: 4 },
        { folderNumber: 2, imageCount: 3 },
      ],
      {
        start: vnDate(2026, 1, 5, 9, 0, 0),
        intraFolderGapSeconds: { min: 600, max: 600 },
        interFolderGapSeconds: { min: 900, max: 900 },
        windows: [{ start: "09:00", end: "10:00" }],
      },
    );
    expect(rollover[1].timestamps[0].getTime()).toBe(
      vnDate(2026, 1, 5, 9, 45, 0).getTime(),
    );
    expect(rollover[1].timestamps[1].getTime()).toBe(
      vnDate(2026, 1, 5, 9, 55, 0).getTime(),
    );
    // 09:55 + 600s = 10:05, outside the 09:00-10:00 window -> next valid day.
    expect(rollover[1].timestamps[2].getTime()).toBe(
      vnDate(2026, 1, 6, 9, 0, 0).getTime(),
    );

    for (const folder of rollover) {
      for (const timestamp of folder.timestamps) {
        const parts = vnParts(timestamp);
        expect(parts.weekday).not.toBe(0);
        expect(parts.minutesOfDay).toBeGreaterThanOrEqual(9 * 60);
        expect(parts.minutesOfDay).toBeLessThan(10 * 60);
      }
    }

    const custom = generateBatchSchedule(
      Array.from({ length: 3 }, (_, index) => ({
        folderNumber: index + 1,
        imageCount: 4,
      })),
      {
        start: vnDate(2026, 1, 5, 9, 0, 0),
        intraFolderGapSeconds: { min: 30, max: 90 },
        interFolderGapSeconds: { min: 300, max: 420 },
        windows: [{ start: "09:00", end: "11:00" }],
      },
    );
    const customIntra: number[] = [];
    const customInter: number[] = [];
    let customPrevious: Date | null = null;
    for (const folder of custom) {
      for (let imageIndex = 0; imageIndex < folder.timestamps.length; imageIndex += 1) {
        const current = folder.timestamps[imageIndex];
        if (customPrevious !== null) {
          const gapSec =
            (current.getTime() - customPrevious.getTime()) / SECOND_MS;
          if (imageIndex === 0) {
            customInter.push(gapSec);
          } else {
            customIntra.push(gapSec);
          }
        }
        customPrevious = current;
      }
    }
    expect(customIntra).toHaveLength(9);
    expect(customInter).toHaveLength(2);
    for (const gap of customIntra) {
      expect(gap).toBeGreaterThanOrEqual(30);
      expect(gap).toBeLessThanOrEqual(90);
    }
    for (const gap of customInter) {
      expect(gap).toBeGreaterThanOrEqual(300);
      expect(gap).toBeLessThanOrEqual(420);
    }
  });

  it("throws RangeError for invalid options", () => {
    const start = vnDate(2026, 1, 5, 8, 45, 0);

    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        windows: [],
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        windows: [{ start: "11:30", end: "08:45" }],
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        windows: [{ start: "25:00", end: "26:00" }],
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        intraFolderGapSeconds: { min: 0, max: 120 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        intraFolderGapSeconds: { min: 120, max: 60 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        interFolderGapSeconds: { min: 1800, max: 1200 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        interFolderGapSeconds: { min: Number.NaN, max: 1800 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        intraFolderGapSeconds: { min: 0.4, max: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start,
        intraFolderGapSeconds: { min: 60, max: Number.POSITIVE_INFINITY },
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateBatchSchedule([{ folderNumber: 1, imageCount: 1 }], {
        start: new Date(Number.NaN),
      }),
    ).toThrow(RangeError);
  });
});
