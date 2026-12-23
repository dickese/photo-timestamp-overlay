import { describe, expect, it } from "vitest";
import {
  dedupeArchiveNames,
  groupBatchFiles,
  isImageFile,
  MAX_BATCH_IMAGES,
  naturalCompare,
  parseFolderNumber,
} from "./batchFiles";

function image(name: string, webkitRelativePath?: string, type = "image/jpeg") {
  return { name, type, webkitRelativePath };
}

describe("parseFolderNumber", () => {
  it("parses the leading integer of a folder name", () => {
    expect(parseFolderNumber("1")).toBe(1);
    expect(parseFolderNumber("02 - Hà Nội")).toBe(2);
    expect(parseFolderNumber(" 10.abc")).toBe(10);
    expect(parseFolderNumber("7 Ấp 3")).toBe(7);
  });

  it("returns null for names that do not start with digits", () => {
    expect(parseFolderNumber("Album")).toBeNull();
    expect(parseFolderNumber("folder 1")).toBeNull();
    expect(parseFolderNumber("")).toBeNull();
    expect(parseFolderNumber("-1")).toBeNull();
  });
});

describe("naturalCompare", () => {
  it("sorts embedded numbers numerically (img2 before img10)", () => {
    const names = ["img10.jpg", "img2.jpg", "img1.jpg", "img20.jpg"];
    expect([...names].sort(naturalCompare)).toEqual([
      "img1.jpg",
      "img2.jpg",
      "img10.jpg",
      "img20.jpg",
    ]);
  });

  it("is case-insensitive for words and deterministic for ties", () => {
    expect(naturalCompare("IMG2.jpg", "img10.jpg")).toBeLessThan(0);
    expect(naturalCompare("Photo-2.jpg", "photo-10.jpg")).toBeLessThan(0);
    expect(naturalCompare("a02.jpg", "a2.jpg")).toBeGreaterThan(0);
    expect(naturalCompare("same.jpg", "same.jpg")).toBe(0);
  });
});

describe("isImageFile", () => {
  it("accepts image MIME types and common image extensions", () => {
    expect(isImageFile({ name: "a.bin", type: "image/jpeg" })).toBe(true);
    expect(isImageFile({ name: "a.JPG", type: "" })).toBe(true);
    expect(isImageFile({ name: "a.webp", type: undefined })).toBe(true);
    expect(isImageFile({ name: "notes.txt", type: "text/plain" })).toBe(false);
    expect(isImageFile({ name: "data.json", type: "application/json" })).toBe(
      false,
    );
  });
});

describe("groupBatchFiles", () => {
  it("groups by first path segment, sorts folders numerically and images naturally", () => {
    const result = groupBatchFiles([
      image("img10.jpg", "1/img10.jpg"),
      image("img2.jpg", "1/img2.jpg"),
      image("IMG1.JPG", "1/IMG1.JPG"),
      image("b.jpg", "2/b.jpg"),
      image("a.jpg", "10/a.jpg"),
      image("c.jpg", "2/c.jpg"),
    ]);

    expect(result.folders.map((folder) => folder.folderNumber)).toEqual([
      1, 2, 10,
    ]);
    expect(result.folders[0].images.map((item) => item.name)).toEqual([
      "IMG1.JPG",
      "img2.jpg",
      "img10.jpg",
    ]);
    expect(result.folders[1].images.map((item) => item.name)).toEqual([
      "b.jpg",
      "c.jpg",
    ]);
    expect(result.unmatched).toEqual([]);
    expect(result.totalImages).toBe(6);
  });

  it("strips the picked root folder segment when numbered folders are nested below it", () => {
    const result = groupBatchFiles([
      image("b.jpg", "Root album/2/b.jpg"),
      image("a.jpg", "Root album/1/a.jpg"),
      image("c.jpg", "Root album/1/c.jpg"),
    ]);

    expect(result.folders.map((folder) => folder.folderNumber)).toEqual([1, 2]);
    expect(result.folders[0].images.map((item) => item.name)).toEqual([
      "a.jpg",
      "c.jpg",
    ]);
    expect(result.unmatched).toEqual([]);
  });

  it("lists non-numeric groups as unmatched instead of guessing a folder", () => {
    const result = groupBatchFiles([
      image("a.jpg", "1/a.jpg"),
      image("x.jpg", "album/x.jpg"),
    ]);

    expect(result.folders.map((folder) => folder.folderNumber)).toEqual([1]);
    expect(result.unmatched).toHaveLength(1);
    expect(result.unmatched[0].label).toBe("album");
    expect(result.unmatched[0].images.map((item) => item.name)).toEqual([
      "x.jpg",
    ]);
  });

  it("keeps images directly inside the stripped root under the root's unmatched name", () => {
    const result = groupBatchFiles([
      image("cover.jpg", "Root/cover.jpg"),
      image("b.jpg", "Root/1/b.jpg"),
    ]);

    expect(result.folders.map((folder) => folder.folderNumber)).toEqual([1]);
    expect(result.folders[0].images.map((item) => item.name)).toEqual(["b.jpg"]);
    expect(result.unmatched).toHaveLength(1);
    expect(result.unmatched[0].label).toBe("Root");
    expect(result.unmatched[0].images.map((item) => item.name)).toEqual([
      "cover.jpg",
    ]);
  });

  it("merges different labels that resolve to the same folder number", () => {
    const result = groupBatchFiles([
      image("b.jpg", "2 - B/b.jpg"),
      image("a.jpg", "2 - A/a.jpg"),
    ]);

    expect(result.folders).toHaveLength(1);
    expect(result.folders[0].folderNumber).toBe(2);
    expect(result.folders[0].images.map((item) => item.name)).toEqual([
      "a.jpg",
      "b.jpg",
    ]);
  });

  it("skips non-image files and reports them", () => {
    const result = groupBatchFiles([
      image("a.jpg", "1/a.jpg"),
      image("notes.txt", "1/notes.txt", "text/plain"),
      image("Thumbs.db", "1/Thumbs.db", ""),
    ]);

    expect(result.folders).toHaveLength(1);
    expect(result.totalImages).toBe(1);
    expect(result.skippedFiles).toEqual(["1/notes.txt", "1/Thumbs.db"]);
  });

  it("falls back to file.name when webkitRelativePath is empty and handles no images", () => {
    expect(groupBatchFiles([])).toEqual({
      folders: [],
      unmatched: [],
      skippedFiles: [],
      totalImages: 0,
    });

    const result = groupBatchFiles([image("photo.jpg")]);
    expect(result.folders).toEqual([]);
    expect(result.unmatched).toHaveLength(1);
    expect(result.unmatched[0].label).toBe("photo.jpg");
  });

  it("exposes the 500-image batch guard", () => {
    expect(MAX_BATCH_IMAGES).toBe(500);
  });
});

describe("dedupeArchiveNames", () => {
  it("adds numeric suffixes before the extension for duplicates", () => {
    expect(dedupeArchiveNames(["a.jpg", "b.jpg", "a.jpg", "a.jpg"])).toEqual([
      "a.jpg",
      "b.jpg",
      "a (2).jpg",
      "a (3).jpg",
    ]);
  });

  it("avoids colliding with names that already contain a suffix", () => {
    expect(dedupeArchiveNames(["a.jpg", "a (2).jpg", "a.jpg"])).toEqual([
      "a.jpg",
      "a (2).jpg",
      "a (3).jpg",
    ]);
  });

  it("handles names without an extension", () => {
    expect(dedupeArchiveNames(["photo", "photo"])).toEqual([
      "photo",
      "photo (2)",
    ]);
  });
});
