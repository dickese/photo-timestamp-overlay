/**
 * Pure helpers for the batch folder tree: natural filename ordering, folder
 * number parsing, grouping picked files into numbered folders, and archive
 * name de-duplication. No DOM APIs.
 */

export const MAX_BATCH_IMAGES = 500;

export interface BatchFileLike {
  name: string;
  type?: string;
  webkitRelativePath?: string;
}

export interface GroupedImage<T extends BatchFileLike> {
  file: T;
  /** Original file name (basename) used for display and archive entry names. */
  name: string;
  /** Full relative path as provided by the picker. */
  sourcePath: string;
}

export interface GroupedFolder<T extends BatchFileLike> {
  folderNumber: number;
  /** Original folder segment that produced the folder number. */
  label: string;
  images: GroupedImage<T>[];
}

export interface UnmatchedGroup<T extends BatchFileLike> {
  label: string;
  images: GroupedImage<T>[];
}

export interface BatchGrouping<T extends BatchFileLike> {
  folders: GroupedFolder<T>[];
  unmatched: UnmatchedGroup<T>[];
  skippedFiles: string[];
  totalImages: number;
}

const IMAGE_EXTENSION = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

export function isImageFile(file: { name: string; type?: string }): boolean {
  if ((file.type ?? "").toLowerCase().startsWith("image/")) {
    return true;
  }

  // Some Windows/browser combinations leave `type` empty for image files.
  return IMAGE_EXTENSION.test(file.name);
}

/**
 * Parses the leading integer of a folder name ("1", "02 - Hà Nội", "10.abc"
 * -> 1, 2, 10). Returns null when the name does not start with digits.
 */
export function parseFolderNumber(label: string): number | null {
  const match = /^\s*(\d+)/.exec(label);
  if (!match) {
    return null;
  }

  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

function isDigits(token: string): boolean {
  return /^\d+$/.test(token);
}

/**
 * Natural, case-insensitive filename comparison: runs of digits are compared
 * numerically, so `img2` sorts before `img10` in every environment.
 */
export function naturalCompare(a: string, b: string): number {
  const tokensA = a.match(/\d+|\D+/g) ?? [];
  const tokensB = b.match(/\d+|\D+/g) ?? [];
  const sharedLength = Math.min(tokensA.length, tokensB.length);

  for (let index = 0; index < sharedLength; index += 1) {
    const tokenA = tokensA[index];
    const tokenB = tokensB[index];
    const digitsA = isDigits(tokenA);
    const digitsB = isDigits(tokenB);

    if (digitsA && digitsB) {
      const normalizedA = tokenA.replace(/^0+(?=\d)/, "");
      const normalizedB = tokenB.replace(/^0+(?=\d)/, "");
      if (normalizedA.length !== normalizedB.length) {
        return normalizedA.length - normalizedB.length;
      }
      if (normalizedA !== normalizedB) {
        return normalizedA < normalizedB ? -1 : 1;
      }
      if (tokenA.length !== tokenB.length) {
        return tokenA.length - tokenB.length;
      }
    } else if (digitsA !== digitsB) {
      return digitsA ? -1 : 1;
    } else {
      const lowerA = tokenA.toLowerCase();
      const lowerB = tokenB.toLowerCase();
      if (lowerA !== lowerB) {
        return lowerA < lowerB ? -1 : 1;
      }
    }
  }

  if (tokensA.length !== tokensB.length) {
    return tokensA.length - tokensB.length;
  }

  return a < b ? -1 : a > b ? 1 : 0;
}

interface PathEntry<T extends BatchFileLike> {
  file: T;
  segments: string[];
  sourcePath: string;
}

function splitPath(rawPath: string): string[] {
  return rawPath
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
}

function sortImages<T extends BatchFileLike>(
  images: GroupedImage<T>[],
): GroupedImage<T>[] {
  return images.sort(
    (a, b) =>
      naturalCompare(a.name, b.name) ||
      naturalCompare(a.sourcePath, b.sourcePath),
  );
}

/**
 * Groups picked files into numbered folders.
 *
 * With `webkitdirectory`, every relative path starts with the picked root
 * folder name (e.g. `Root/1/a.jpg`). When all files share that single
 * non-numeric root segment and at least one file is nested deeper, the root
 * segment is stripped so the numbered folders below it (`1`, `2`, ...) are
 * recognized. Files directly inside the root stay under the root's own name.
 * In all other cases the first path segment is the folder group.
 *
 * Non-image files are skipped; groups whose leading segment is not numeric are
 * returned in `unmatched` instead of being guessed.
 */
export function groupBatchFiles<T extends BatchFileLike>(
  files: readonly T[],
): BatchGrouping<T> {
  const skippedFiles: string[] = [];
  const entries: PathEntry<T>[] = [];

  for (const file of files) {
    const rawPath =
      file.webkitRelativePath && file.webkitRelativePath.trim() !== ""
        ? file.webkitRelativePath
        : file.name;
    const segments = splitPath(rawPath);

    if (!isImageFile(file)) {
      skippedFiles.push(rawPath);
      continue;
    }

    entries.push({ file, segments, sourcePath: segments.join("/") });
  }

  if (entries.length === 0) {
    return { folders: [], unmatched: [], skippedFiles, totalImages: 0 };
  }

  const topSegments = entries.map((entry) => entry.segments[0] ?? "");
  const allSameTop = topSegments.every((segment) => segment === topSegments[0]);
  const maxDepth = Math.max(...entries.map((entry) => entry.segments.length));
  const stripRoot =
    allSameTop &&
    topSegments[0] !== "" &&
    parseFolderNumber(topSegments[0]) === null &&
    maxDepth >= 3;

  const numericGroups = new Map<
    number,
    { folderNumber: number; label: string; images: GroupedImage<T>[] }
  >();
  const unmatchedGroups = new Map<string, UnmatchedGroup<T>>();

  for (const entry of entries) {
    const { segments } = entry;
    let label: string;
    let name: string;

    if (stripRoot && segments.length <= 2) {
      label = segments[0];
      name = segments[segments.length - 1];
    } else {
      const groupIndex = stripRoot ? 1 : 0;
      label = segments[groupIndex] ?? segments[0] ?? "";
      name = segments[segments.length - 1];
    }

    const image: GroupedImage<T> = {
      file: entry.file,
      name,
      sourcePath: entry.sourcePath,
    };
    const folderNumber = parseFolderNumber(label);

    if (folderNumber === null) {
      const group = unmatchedGroups.get(label) ?? { label, images: [] };
      group.images.push(image);
      unmatchedGroups.set(label, group);
      continue;
    }

    const group = numericGroups.get(folderNumber) ?? {
      folderNumber,
      label,
      images: [],
    };
    group.images.push(image);
    numericGroups.set(folderNumber, group);
  }

  const folders = Array.from(numericGroups.values())
    .sort((a, b) => a.folderNumber - b.folderNumber)
    .map((group) => ({
      folderNumber: group.folderNumber,
      label: group.label,
      images: sortImages(group.images),
    }));
  const unmatched = Array.from(unmatchedGroups.values())
    .sort((a, b) => naturalCompare(a.label, b.label))
    .map((group) => ({ label: group.label, images: sortImages(group.images) }));

  const totalImages = folders.reduce(
    (sum, folder) => sum + folder.images.length,
    unmatched.reduce((sum, group) => sum + group.images.length, 0),
  );

  return { folders, unmatched, skippedFiles, totalImages };
}

function splitExtension(name: string): { base: string; extension: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) {
    return { base: name, extension: "" };
  }

  return { base: name.slice(0, dot), extension: name.slice(dot) };
}

/**
 * Makes archive entry names unique inside one folder: a repeated name gets a
 * ` (2)`, ` (3)`, ... suffix before its extension.
 */
export function dedupeArchiveNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  const result: string[] = [];

  for (const name of names) {
    let candidate = name;
    if (used.has(candidate)) {
      const { base, extension } = splitExtension(name);
      let suffix = 2;
      candidate = `${base} (${suffix})${extension}`;
      while (used.has(candidate)) {
        suffix += 1;
        candidate = `${base} (${suffix})${extension}`;
      }
    }

    used.add(candidate);
    result.push(candidate);
  }

  return result;
}
