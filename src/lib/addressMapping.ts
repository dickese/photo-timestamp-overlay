/**
 * Pure mapping from raw Excel rows (array of cell arrays) to the three
 * address lines rendered under the timestamp:
 *   [house number + street, ward/commune + district, province/city]
 *
 * No DOM or Excel-library types leak into this module so it stays directly
 * unit-testable with synthetic rows.
 */

export type AddressTriple = [string, string, string];

export interface AddressMappingResult {
  /** Folder number (STT) -> three overlay address lines. Keeps the first row per STT. */
  map: Map<number, AddressTriple>;
  /** STT values that appeared more than once; only the first row was kept. */
  duplicates: number[];
  /** Zero-based index of the detected header row, or null when none was found. */
  headerRowIndex: number | null;
}

type RawCell = unknown;

interface HeaderColumns {
  stt: number;
  address: number;
  district: number;
  province: number;
}

const PROVINCE_ALIASES: Readonly<Record<string, string>> = {
  hcm: "Thành phố Hồ Chí Minh",
  "tp hcm": "Thành phố Hồ Chí Minh",
  tphcm: "Thành phố Hồ Chí Minh",
  "ho chi minh": "Thành phố Hồ Chí Minh",
  "tp ho chi minh": "Thành phố Hồ Chí Minh",
  "thanh pho ho chi minh": "Thành phố Hồ Chí Minh",
  hn: "Thành phố Hà Nội",
  "tp hn": "Thành phố Hà Nội",
  tphn: "Thành phố Hà Nội",
  "ha noi": "Thành phố Hà Nội",
  "tp ha noi": "Thành phố Hà Nội",
  "thanh pho ha noi": "Thành phố Hà Nội",
  dn: "Thành phố Đà Nẵng",
  "tp dn": "Thành phố Đà Nẵng",
  "da nang": "Thành phố Đà Nẵng",
  "tp da nang": "Thành phố Đà Nẵng",
  "thanh pho da nang": "Thành phố Đà Nẵng",
  hp: "Thành phố Hải Phòng",
  "hai phong": "Thành phố Hải Phòng",
  "tp hai phong": "Thành phố Hải Phòng",
  "thanh pho hai phong": "Thành phố Hải Phòng",
  ct: "Thành phố Cần Thơ",
  "can tho": "Thành phố Cần Thơ",
  "tp can tho": "Thành phố Cần Thơ",
  "thanh pho can tho": "Thành phố Cần Thơ",
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function cellToText(cell: RawCell): string {
  return cell === null || cell === undefined ? "" : String(cell);
}

/** Lowercase, strip Vietnamese diacritics and collapse whitespace for header matching. */
function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/\s+/g, " ")
    .trim();
}

function upperFirstCasedLetter(word: string): string {
  const lower = word.toLowerCase();

  for (let index = 0; index < lower.length; index += 1) {
    const char = lower[index];
    const upper = char.toUpperCase();
    if (upper !== char) {
      return lower.slice(0, index) + upper + lower.slice(index + 1);
    }
  }

  return lower;
}

/**
 * Title-cases every word (lowercase, then uppercase its first letter) while
 * leaving numbers and punctuation untouched. Handles Vietnamese diacritics.
 */
export function toTitleCase(value: string): string {
  const collapsed = collapseWhitespace(value);
  if (collapsed === "") {
    return "";
  }

  return collapsed
    .split(" ")
    .map((word) => upperFirstCasedLetter(word))
    .join(" ");
}

/**
 * Normalizes the province/city cell: known abbreviations are expanded to their
 * canonical name (e.g. `HCM` -> `Thành phố Hồ Chí Minh`), everything else is
 * title-cased.
 */
export function normalizeProvince(raw: string): string {
  const collapsed = collapseWhitespace(raw);
  if (collapsed === "") {
    return "";
  }

  const key = normalizeForMatch(collapsed)
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  const canonical = PROVINCE_ALIASES[key];

  return canonical ?? toTitleCase(collapsed);
}

/**
 * Splits an address cell at its LAST comma and combines the ward part with the
 * district column. A cell without a comma is treated as house number + street
 * only, in which case line 2 contains just the district.
 */
export function buildAddressTriple(
  addressRaw: string,
  districtRaw: string,
  provinceRaw: string,
): AddressTriple {
  const address = collapseWhitespace(addressRaw);
  const lastComma = address.lastIndexOf(",");

  let street: string;
  let ward: string;

  if (lastComma === -1) {
    street = address;
    ward = "";
  } else {
    street = collapseWhitespace(address.slice(0, lastComma));
    ward = collapseWhitespace(address.slice(lastComma + 1));
  }

  const district = collapseWhitespace(districtRaw);

  let line2Source: string;
  if (ward !== "" && district !== "") {
    line2Source = `${ward}, ${district}`;
  } else if (ward !== "") {
    line2Source = ward;
  } else {
    line2Source = district;
  }

  return [
    toTitleCase(street),
    toTitleCase(line2Source),
    normalizeProvince(provinceRaw),
  ];
}

function isSttHeader(normalized: string): boolean {
  return /^stt($|[^a-z])/.test(normalized);
}

function isAddressHeader(normalized: string): boolean {
  return normalized.includes("dia chi");
}

function isDistrictHeader(normalized: string): boolean {
  return (
    normalized.includes("huyen") ||
    normalized.includes("thi xa") ||
    normalized.includes("thi tran") ||
    normalized.includes("t.pho") ||
    /(^|[\s/(])t\s*\.?\s*pho/.test(normalized) ||
    /(^|[\s/(])quan([\s/).:]|$)/.test(normalized)
  );
}

function isProvinceHeader(normalized: string): boolean {
  return normalized.split(/[^a-z0-9]+/).includes("tinh");
}

function findHeaderColumns(row: readonly RawCell[]): HeaderColumns | null {
  const cells = row.map((cell) => normalizeForMatch(cellToText(cell)));

  const stt = cells.findIndex(isSttHeader);
  if (stt === -1) {
    return null;
  }

  const address = cells.findIndex(
    (cell, index) => index !== stt && isAddressHeader(cell),
  );
  if (address === -1) {
    return null;
  }

  const district = cells.findIndex(
    (cell, index) =>
      index !== stt && index !== address && isDistrictHeader(cell),
  );
  const province = cells.findIndex(
    (cell, index) =>
      index !== stt &&
      index !== address &&
      index !== district &&
      isProvinceHeader(cell),
  );

  return { stt, address, district, province };
}

function parseStt(raw: string): number | null {
  const compact = raw.replace(/\s+/g, "");
  const match = /^(\d+)(?:\.0+)?$/.exec(compact);
  if (!match) {
    return null;
  }

  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

function rowAt(rows: readonly (readonly RawCell[])[], index: number): readonly RawCell[] {
  return rows[index] ?? [];
}

/**
 * Finds the first row that contains both an STT column and a column whose
 * header contains "Địa chỉ" (case/diacritic-insensitive), then builds the
 * STT -> address triple map from every following row. Rows with a missing or
 * non-numeric STT or an empty address are skipped; duplicate STT values keep
 * the first row and are reported in `duplicates`.
 */
export function extractAddressMapping(
  rows: readonly (readonly RawCell[])[],
): AddressMappingResult {
  let headerRowIndex: number | null = null;
  let columns: HeaderColumns | null = null;

  for (let index = 0; index < rows.length; index += 1) {
    const candidate = findHeaderColumns(rowAt(rows, index));
    if (candidate) {
      headerRowIndex = index;
      columns = candidate;
      break;
    }
  }

  const map = new Map<number, AddressTriple>();
  const duplicateSet = new Set<number>();

  if (headerRowIndex === null || columns === null) {
    return { map, duplicates: [], headerRowIndex: null };
  }

  for (let index = headerRowIndex + 1; index < rows.length; index += 1) {
    const row = rowAt(rows, index);
    const stt = parseStt(cellToText(row[columns.stt]));
    if (stt === null) {
      continue;
    }

    const address = collapseWhitespace(cellToText(row[columns.address]));
    if (address === "") {
      continue;
    }

    if (map.has(stt)) {
      duplicateSet.add(stt);
      continue;
    }

    const district =
      columns.district === -1 ? "" : cellToText(row[columns.district]);
    const province =
      columns.province === -1 ? "" : cellToText(row[columns.province]);

    map.set(stt, buildAddressTriple(address, district, province));
  }

  return {
    map,
    duplicates: Array.from(duplicateSet).sort((a, b) => a - b),
    headerRowIndex,
  };
}
