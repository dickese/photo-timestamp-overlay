import { describe, expect, it } from "vitest";
import {
  columnLettersToIndex,
  EXCEL_MAX_ROW_NUMBER,
  MAX_MATERIALIZED_ROWS,
  resolveWorksheetRowNumber,
  storeMaterializedRow,
} from "./xlsxReader";

describe("columnLettersToIndex", () => {
  it("converts Excel column letters to zero-based indexes", () => {
    expect(columnLettersToIndex("A")).toBe(0);
    expect(columnLettersToIndex("B")).toBe(1);
    expect(columnLettersToIndex("Z")).toBe(25);
    expect(columnLettersToIndex("AA")).toBe(26);
    expect(columnLettersToIndex("AB")).toBe(27);
    expect(columnLettersToIndex("c")).toBe(2);
  });

  it("returns -1 for empty or invalid references", () => {
    expect(columnLettersToIndex("")).toBe(-1);
    expect(columnLettersToIndex("A1")).toBe(-1);
    expect(columnLettersToIndex("1")).toBe(-1);
  });
});

describe("resolveWorksheetRowNumber", () => {
  it("uses an explicit positive integer row attribute or falls back to previous + 1", () => {
    expect(resolveWorksheetRowNumber("11", 3)).toBe(11);
    expect(resolveWorksheetRowNumber(" 1 ", 0)).toBe(1);
    expect(resolveWorksheetRowNumber(null, 10)).toBe(11);
    expect(resolveWorksheetRowNumber("", 10)).toBe(11);
    expect(resolveWorksheetRowNumber("0", 10)).toBe(11);
    expect(resolveWorksheetRowNumber("-3", 10)).toBe(11);
    expect(resolveWorksheetRowNumber("abc", 10)).toBe(11);
    expect(resolveWorksheetRowNumber("1.5", 10)).toBe(11);
  });

  it("accepts the last valid Excel row and rejects rows beyond it", () => {
    expect(EXCEL_MAX_ROW_NUMBER).toBe(1_048_576);
    expect(resolveWorksheetRowNumber("1048576", 0)).toBe(1_048_576);
    expect(resolveWorksheetRowNumber("1048577", 0)).toBeNull();
    expect(resolveWorksheetRowNumber("9999999", 0)).toBeNull();
    expect(resolveWorksheetRowNumber(null, EXCEL_MAX_ROW_NUMBER)).toBeNull();
  });
});

describe("storeMaterializedRow", () => {
  it("stores rows at their dense index within both caps", () => {
    expect(MAX_MATERIALIZED_ROWS).toBe(65_536);
    const rows: string[][] = [];
    storeMaterializedRow(rows, 11, ["a"]);
    storeMaterializedRow(rows, MAX_MATERIALIZED_ROWS, ["z"]);
    expect(rows).toHaveLength(MAX_MATERIALIZED_ROWS);
    expect(rows[10]).toEqual(["a"]);
    expect(rows[MAX_MATERIALIZED_ROWS - 1]).toEqual(["z"]);
  });

  it("ignores rows past the materialization cap, past Excel's max, or out of range", () => {
    const rows: string[][] = [["first"]];
    storeMaterializedRow(rows, MAX_MATERIALIZED_ROWS + 1, ["x"]);
    storeMaterializedRow(rows, EXCEL_MAX_ROW_NUMBER, ["y"]);
    storeMaterializedRow(rows, 0, ["bad"]);
    storeMaterializedRow(rows, -1, ["bad"]);
    storeMaterializedRow(rows, 1.5, ["bad"]);
    expect(rows).toEqual([["first"]]);
  });
});
