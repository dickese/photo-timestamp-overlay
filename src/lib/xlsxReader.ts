/**
 * Minimal `.xlsx` reader for the browser.
 *
 * Dependency choice: JSZip + DOMParser instead of the SheetJS `xlsx` npm
 * package. The npm `xlsx` release line is stale (0.18.5) and carries known
 * prototype-pollution / ReDoS advisories that were only fixed on SheetJS's
 * own distribution channel. JSZip is already required for ZIP export and has
 * no audit findings, and the browser's DOMParser handles the OOXML parts
 * (workbook, relationships, sharedStrings, worksheet cells) robustly for files
 * produced by common Excel writers: shared strings (`t="s"`), inline strings
 * (`t="inlineStr"`), rich-text runs, formulas with cached values, sparse cells
 * and multiple sheets in workbook order.
 *
 * JSZip is loaded with a dynamic import so it stays out of the initial bundle.
 */

const RELATIONSHIP_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Guard against pathological column references (Excel's max is 16384). */
const MAX_COLUMNS = 512;

/** Excel's last valid worksheet row (1-based). */
export const EXCEL_MAX_ROW_NUMBER = 1_048_576;

/** Upper bound on dense rows materialized from one worksheet. */
export const MAX_MATERIALIZED_ROWS = 65_536;

export interface XlsxSheetRows {
  name: string;
  /** Dense rows; each cell is text. Missing cells are empty strings. */
  rows: string[][];
}

interface WorkbookSheetRef {
  name: string;
  sheetPath: string;
}

function parseXml(xml: string, label: string): Document {
  // Relies on browser DOMParser XML mitigations (no external entity resolution, expansion caps) for user-picked local files.
  const parser = new DOMParser();
  const document = parser.parseFromString(xml, "application/xml");

  if (
    !document.documentElement ||
    document.getElementsByTagNameNS("*", "parsererror").length > 0 ||
    document.getElementsByTagName("parsererror").length > 0
  ) {
    throw new Error(`Không đọc được XML của ${label}.`);
  }

  return document;
}

/** Concatenates `<t>` text under a shared-string `<si>` or inline `<is>` element, skipping phonetic `<rPh>` runs. */
function extractRichText(container: Element): string {
  const textNodes = Array.from(container.getElementsByTagNameNS("*", "t"));
  let result = "";

  for (const node of textNodes) {
    let phonetic = false;
    let parent = node.parentElement;
    while (parent && parent !== container) {
      if ((parent.localName ?? parent.nodeName) === "rPh") {
        phonetic = true;
        break;
      }
      parent = parent.parentElement;
    }

    if (!phonetic) {
      result += node.textContent ?? "";
    }
  }

  return result;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) {
    return [];
  }

  const document = parseXml(xml, "sharedStrings.xml");
  const items = Array.from(document.getElementsByTagNameNS("*", "si"));
  return items.map(extractRichText);
}

/** Converts Excel column letters (`A` -> 0, `Z` -> 25, `AA` -> 26). */
export function columnLettersToIndex(letters: string): number {
  if (letters === "") {
    return -1;
  }

  let index = 0;
  for (const char of letters.toUpperCase()) {
    const code = char.charCodeAt(0) - 64;
    if (code < 1 || code > 26) {
      return -1;
    }
    index = index * 26 + code;
  }

  return index - 1;
}

function resolveWorkbookTarget(target: string): string {
  const cleaned = target.replace(/\\/g, "/");
  if (cleaned.startsWith("/")) {
    return cleaned.replace(/^\/+/, "");
  }

  const resolved: string[] = [];
  for (const part of `xl/${cleaned}`.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }

  return resolved.join("/");
}

function parseWorkbookRefs(
  workbookXml: string,
  relationshipsXml: string | null,
): WorkbookSheetRef[] {
  const relationships = new Map<string, string>();

  if (relationshipsXml) {
    const relationshipDocument = parseXml(
      relationshipsXml,
      "workbook.xml.rels",
    );
    for (const relationship of Array.from(
      relationshipDocument.getElementsByTagNameNS("*", "Relationship"),
    )) {
      const id = relationship.getAttribute("Id");
      const target = relationship.getAttribute("Target");
      if (id && target) {
        relationships.set(id, target);
      }
    }
  }

  const workbookDocument = parseXml(workbookXml, "workbook.xml");
  const sheets = Array.from(
    workbookDocument.getElementsByTagNameNS("*", "sheet"),
  );

  return sheets.map((sheet, index) => {
    const name = sheet.getAttribute("name") ?? `Sheet ${index + 1}`;
    const relationshipId =
      sheet.getAttributeNS(RELATIONSHIP_NS, "id") ??
      sheet.getAttribute("r:id") ??
      sheet.getAttribute("id");
    const target = relationshipId
      ? relationships.get(relationshipId)
      : undefined;

    return {
      name,
      sheetPath: target
        ? resolveWorkbookTarget(target)
        : `xl/worksheets/sheet${index + 1}.xml`,
    };
  });
}

function readCellValue(cell: Element, sharedStrings: readonly string[]): string {
  const type = cell.getAttribute("t") ?? "n";

  if (type === "inlineStr") {
    const inline = cell.getElementsByTagNameNS("*", "is")[0];
    return inline ? extractRichText(inline) : "";
  }

  const valueElement = cell.getElementsByTagNameNS("*", "v")[0];
  const raw = valueElement?.textContent ?? "";

  if (type === "s") {
    const sharedIndex = Number(raw.trim());
    return Number.isInteger(sharedIndex) &&
      sharedIndex >= 0 &&
      sharedIndex < sharedStrings.length
      ? sharedStrings[sharedIndex]
      : "";
  }

  if (type === "b") {
    const trimmed = raw.trim();
    return trimmed === "1" ? "TRUE" : trimmed === "0" ? "FALSE" : raw;
  }

  return raw;
}

/**
 * Resolves a `<row r="…">` attribute to a 1-based Excel row number, or null
 * when the row is beyond Excel's maximum row. Missing/invalid attributes fall
 * back to the previous row number + 1 (unchanged behavior for normal files).
 */
export function resolveWorksheetRowNumber(
  rowAttribute: string | null,
  previousRowNumber: number,
): number | null {
  const parsed = Number(rowAttribute);
  const rowNumber =
    Number.isInteger(parsed) && parsed > 0 ? parsed : previousRowNumber + 1;

  if (!Number.isInteger(rowNumber) || rowNumber < 1) {
    return null;
  }
  return rowNumber > EXCEL_MAX_ROW_NUMBER ? null : rowNumber;
}

/**
 * Places a materialized row at its dense index. Rows beyond
 * MAX_MATERIALIZED_ROWS (or outside Excel's range) are ignored so a hostile
 * `r="1048576"` cannot allocate a million-entry sparse array.
 */
export function storeMaterializedRow(
  rows: string[][],
  rowNumber: number,
  cells: string[],
): void {
  if (
    !Number.isInteger(rowNumber) ||
    rowNumber < 1 ||
    rowNumber > MAX_MATERIALIZED_ROWS ||
    rowNumber > EXCEL_MAX_ROW_NUMBER
  ) {
    return;
  }

  rows[rowNumber - 1] = cells;
}

function parseWorksheetRows(
  sheetXml: string,
  sharedStrings: readonly string[],
): string[][] {
  const document = parseXml(sheetXml, "worksheet.xml");
  const rowElements = Array.from(document.getElementsByTagNameNS("*", "row"));
  const sparseRows: string[][] = [];
  let lastRowNumber = 0;

  for (const rowElement of rowElements) {
    const rowNumber = resolveWorksheetRowNumber(
      rowElement.getAttribute("r"),
      lastRowNumber,
    );
    if (rowNumber === null) {
      continue;
    }
    lastRowNumber = rowNumber;
    if (rowNumber > MAX_MATERIALIZED_ROWS) {
      // Stop materializing (and reading cells) beyond the row cap.
      continue;
    }

    const cells: string[] = [];
    let nextColumn = 0;

    for (const cellElement of Array.from(
      rowElement.getElementsByTagNameNS("*", "c"),
    )) {
      const reference = cellElement.getAttribute("r");
      let column = -1;
      if (reference) {
        const letters = /^([A-Za-z]+)/.exec(reference);
        if (letters) {
          column = columnLettersToIndex(letters[1]);
        }
      }

      if (column < 0 || column >= MAX_COLUMNS) {
        column = nextColumn < MAX_COLUMNS ? nextColumn : -1;
      }
      if (column === -1) {
        continue;
      }

      nextColumn = column + 1;
      cells[column] = readCellValue(cellElement, sharedStrings);
    }

    storeMaterializedRow(
      sparseRows,
      rowNumber,
      Array.from(
        { length: cells.length },
        (_, index) => cells[index] ?? "",
      ),
    );
  }

  const rows: string[][] = [];
  for (let index = 0; index < sparseRows.length; index += 1) {
    rows.push(sparseRows[index] ?? []);
  }
  return rows;
}

function findZipEntry(
  zip: import("jszip"),
  path: string,
): import("jszip").JSZipObject | null {
  const normalized = path.replace(/^\/+/, "");
  const direct = zip.file(normalized);
  if (direct) {
    return direct;
  }

  const lower = normalized.toLowerCase();
  const match = zip
    .file(/.*/)
    .find(
      (entry) =>
        !entry.dir &&
        entry.name.replace(/^\/+/, "").toLowerCase() === lower,
    );
  return match ?? null;
}

async function readZipText(
  zip: import("jszip"),
  path: string,
): Promise<string | null> {
  const entry = findZipEntry(zip, path);
  return entry ? entry.async("string") : null;
}

/**
 * Reads every worksheet in workbook order. Browser-only (uses DOMParser).
 * Throws when the buffer is not a readable `.xlsx` archive.
 */
export async function readXlsxSheets(
  data: ArrayBuffer,
): Promise<XlsxSheetRows[]> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);

  const sharedStrings = parseSharedStrings(
    await readZipText(zip, "xl/sharedStrings.xml"),
  );
  const workbookXml = await readZipText(zip, "xl/workbook.xml");

  if (!workbookXml) {
    const fallbackXml = await readZipText(zip, "xl/worksheets/sheet1.xml");
    if (!fallbackXml) {
      throw new Error("File .xlsx không hợp lệ: thiếu workbook.xml.");
    }
    return [
      {
        name: "Sheet1",
        rows: parseWorksheetRows(fallbackXml, sharedStrings),
      },
    ];
  }

  const relationshipsXml = await readZipText(
    zip,
    "xl/_rels/workbook.xml.rels",
  );
  const references = parseWorkbookRefs(workbookXml, relationshipsXml);

  const sheets: XlsxSheetRows[] = [];
  for (const reference of references) {
    const sheetXml = await readZipText(zip, reference.sheetPath);
    if (sheetXml === null) {
      sheets.push({ name: reference.name, rows: [] });
      continue;
    }
    sheets.push({
      name: reference.name,
      rows: parseWorksheetRows(sheetXml, sharedStrings),
    });
  }

  if (sheets.length === 0) {
    const fallbackXml = await readZipText(zip, "xl/worksheets/sheet1.xml");
    if (fallbackXml) {
      sheets.push({
        name: "Sheet1",
        rows: parseWorksheetRows(fallbackXml, sharedStrings),
      });
    }
  }

  return sheets;
}
