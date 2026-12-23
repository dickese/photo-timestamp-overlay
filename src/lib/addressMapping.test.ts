import { describe, expect, it } from "vitest";
import {
  buildAddressTriple,
  extractAddressMapping,
  normalizeProvince,
  toTitleCase,
} from "./addressMapping";

const HEADER = [
  "STT",
  "Mã KH",
  "Tên",
  "Họ tên",
  "Địa chỉ (Số, Đường, Ấp Xã/Phường)",
  "T.phố/Thị xã/huyện",
  "Tỉnh",
  "Điện thoại",
];

type TestCell = string | number;

function rowsWithHeaderAt(
  rowIndex: number,
  after: TestCell[][],
): TestCell[][] {
  const rows: TestCell[][] = [];
  for (let index = 0; index < rowIndex; index += 1) {
    rows.push(index === 0 ? ["DANH SÁCH KHÁCH HÀNG"] : []);
  }
  rows.push(HEADER);
  rows.push(...after);
  return rows;
}

describe("toTitleCase", () => {
  it("lowercases words then uppercases their first letter, keeping Vietnamese diacritics", () => {
    expect(toTitleCase("24 ĐƯỜNG 6")).toBe("24 Đường 6");
    expect(toTitleCase("TRƯỜNG THỌ, THỦ ĐỨC")).toBe("Trường Thọ, Thủ Đức");
    expect(toTitleCase(" ấp   bÌnh   thỚi  ")).toBe("Ấp Bình Thới");
  });

  it("leaves numbers and punctuation tokens untouched", () => {
    expect(toTitleCase("12/3a đường số 2")).toBe("12/3A Đường Số 2");
    expect(toTitleCase("khu phố 1 - hẻm 24/5")).toBe("Khu Phố 1 - Hẻm 24/5");
    expect(toTitleCase("")).toBe("");
  });
});

describe("normalizeProvince", () => {
  it("expands HCM (any casing) to the canonical city name", () => {
    expect(normalizeProvince("HCM")).toBe("Thành phố Hồ Chí Minh");
    expect(normalizeProvince(" hcm ")).toBe("Thành phố Hồ Chí Minh");
    expect(normalizeProvince("TP.HCM")).toBe("Thành phố Hồ Chí Minh");
    expect(normalizeProvince("Thành phố Hồ Chí Minh")).toBe(
      "Thành phố Hồ Chí Minh",
    );
    expect(normalizeProvince("TP. Hồ Chí Minh")).toBe(
      "Thành phố Hồ Chí Minh",
    );
  });

  it("title-cases unknown provinces without changing numbers", () => {
    expect(normalizeProvince("ĐỒNG NAI")).toBe("Đồng Nai");
    expect(normalizeProvince("BÀ RỊA - VŨNG TÀU")).toBe("Bà Rịa - Vũng Tàu");
    expect(normalizeProvince("")).toBe("");
  });
});

describe("buildAddressTriple", () => {
  it("splits a comma address at the last comma and joins ward with district", () => {
    expect(
      buildAddressTriple("24 ĐƯỜNG 6 , TRƯỜNG THỌ", "THỦ ĐỨC", "HCM"),
    ).toEqual([
      "24 Đường 6",
      "Trường Thọ, Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
  });

  it("uses only the district on line 2 when the address has no comma", () => {
    expect(buildAddressTriple("57 DÂN CHỦ", "THỦ ĐỨC", "HCM")).toEqual([
      "57 Dân Chủ",
      "Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
  });

  it("treats everything before the last comma as line 1 when there are several commas", () => {
    expect(
      buildAddressTriple(
        "12/3A ĐƯỜNG SỐ 2, KHU PHỐ 1, PHƯỜNG LINH TRUNG",
        "THỦ ĐỨC",
        "HCM",
      ),
    ).toEqual([
      "12/3A Đường Số 2, Khu Phố 1",
      "Phường Linh Trung, Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
  });

  it("collapses whitespace/newlines and handles a missing district or ward", () => {
    expect(
      buildAddressTriple(
        "  24   ĐƯỜNG 6,\nTRƯỜNG THỌ  ",
        "  THỦ   ĐỨC ",
        " HCM ",
      ),
    ).toEqual([
      "24 Đường 6",
      "Trường Thọ, Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
    expect(buildAddressTriple("24 ĐƯỜNG 6, TRƯỜNG THỌ", "", "HCM")).toEqual([
      "24 Đường 6",
      "Trường Thọ",
      "Thành phố Hồ Chí Minh",
    ]);
    expect(buildAddressTriple("24 ĐƯỜNG 6, TRƯỜNG THỌ", "THỦ ĐỨC", "")).toEqual(
      ["24 Đường 6", "Trường Thọ, Thủ Đức", ""],
    );
  });
});

describe("extractAddressMapping", () => {
  it("finds a header that is not on row 1 and builds synthetic rows", () => {
    const rows = rowsWithHeaderAt(10, [
      [
        "1",
        "KH01",
        "A",
        "Nguyễn Văn A",
        "24 ĐƯỜNG 6 , TRƯỜNG THỌ",
        "THỦ ĐỨC",
        "HCM",
        "0900000001",
      ],
      [
        "2",
        "KH02",
        "B",
        "Trần Thị B",
        "57 DÂN CHỦ",
        "THỦ ĐỨC",
        "HCM",
        "0900000002",
      ],
    ]);

    const result = extractAddressMapping(rows);

    expect(result.headerRowIndex).toBe(10);
    expect(result.duplicates).toEqual([]);
    expect(result.map.get(1)).toEqual([
      "24 Đường 6",
      "Trường Thọ, Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
    expect(result.map.get(2)).toEqual([
      "57 Dân Chủ",
      "Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
  });

  it("matches headers case- and diacritic-insensitively", () => {
    const rows = [
      ["stt", "ten", "dia chi", "t.pho/thi xa/huyen", "tinh"],
      ["1", "A", "24 Đường 6, Trường Thọ", "Thủ Đức", "hcm"],
    ];

    const result = extractAddressMapping(rows);

    expect(result.headerRowIndex).toBe(0);
    expect(result.map.get(1)).toEqual([
      "24 Đường 6",
      "Trường Thọ, Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
  });

  it("skips rows with missing/non-numeric STT or empty address and accepts numeric/01 STT cells", () => {
    const rows = rowsWithHeaderAt(2, [
      ["", "KH", "T", "N", "24 ĐƯỜNG 6, TRƯỜNG THỌ", "THỦ ĐỨC", "HCM"],
      ["abc", "KH", "T", "N", "25 ĐƯỜNG 6, TRƯỜNG THỌ", "THỦ ĐỨC", "HCM"],
      ["3", "KH", "T", "N", "", "THỦ ĐỨC", "HCM"],
      ["4", "KH", "T", "N", "   ", "THỦ ĐỨC", "HCM"],
      [5, "KH", "T", "N", "57 DÂN CHỦ", "THỦ ĐỨC", "HCM"],
      ["06", "KH", "T", "N", "57 DÂN CHỦ , PHƯỜNG LINH TRUNG", "THỦ ĐỨC", "HCM"],
    ]);

    const result = extractAddressMapping(rows);

    expect(Array.from(result.map.keys())).toEqual([5, 6]);
    expect(result.map.get(5)).toEqual([
      "57 Dân Chủ",
      "Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
  });

  it("keeps the first row for duplicate STT and reports the duplicate", () => {
    const rows = rowsWithHeaderAt(1, [
      ["1", "KH", "T", "N", "24 ĐƯỜNG 6, TRƯỜNG THỌ", "THỦ ĐỨC", "HCM"],
      ["1", "KH", "T", "N", "99 ĐƯỜNG KHÁC, PHƯỜNG KHÁC", "QUẬN 1", "HCM"],
      ["2", "KH", "T", "N", "57 DÂN CHỦ", "THỦ ĐỨC", "HCM"],
      ["2", "KH", "T", "N", "58 DÂN CHỦ", "THỦ ĐỨC", "HCM"],
      ["2", "KH", "T", "N", "59 DÂN CHỦ", "THỦ ĐỨC", "HCM"],
    ]);

    const result = extractAddressMapping(rows);

    expect(result.duplicates).toEqual([1, 2]);
    expect(result.map.get(1)).toEqual([
      "24 Đường 6",
      "Trường Thọ, Thủ Đức",
      "Thành phố Hồ Chí Minh",
    ]);
    expect(result.map.get(2)?.[0]).toBe("57 Dân Chủ");
    expect(result.map.size).toBe(2);
  });

  it("returns an empty result when no header row is present", () => {
    const result = extractAddressMapping([
      ["Tên", "Địa chỉ"],
      ["A", "24 Đường 6"],
    ]);

    expect(result.headerRowIndex).toBeNull();
    expect(result.map.size).toBe(0);
    expect(result.duplicates).toEqual([]);
    expect(extractAddressMapping([]).headerRowIndex).toBeNull();
  });
});
