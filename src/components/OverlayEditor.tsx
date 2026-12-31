"use client";

import {
  type ChangeEvent,
  type DragEvent,
  type InputHTMLAttributes,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  extractAddressMapping,
  type AddressMappingResult,
} from "@/lib/addressMapping";
import {
  dedupeArchiveNames,
  groupBatchFiles,
  MAX_BATCH_IMAGES,
} from "@/lib/batchFiles";
import {
  DEFAULT_INTER_FOLDER_GAP_SECONDS,
  DEFAULT_INTRA_FOLDER_GAP_SECONDS,
  DEFAULT_WORK_WINDOWS,
  formatVietnamDateTimeLocal,
  generateBatchSchedule,
  parseVietnamDateTimeLocal,
  toVietnamWallClockLocalDate,
} from "@/lib/batchSchedule";
import {
  canvasToJpegBlob,
  canvasToPngBlob,
  JPEG_QUALITY,
  PNG_MIME_TYPE,
  renderPhotoOverlay,
} from "@/lib/canvasRenderer";
import { formatTimestamp } from "@/lib/overlayLayout";
import {
  createSession,
  deleteEdit,
  deleteSession,
  getAsset,
  getSession,
  listEdits,
  listFolders,
  listSessions,
  newSessionId,
  SessionStorageError,
  saveAsset,
  updateSession,
  upsertEdit,
  upsertFolder,
} from "@/lib/sessionRepository";
import type { SessionRecord } from "@/types/session";
import { readXlsxSheets } from "@/lib/xlsxReader";

type AddressLines = [string, string, string];
type AddImagesSource = "file" | "paste";

interface QueueItem {
  id: string;
  /** Decoded image; null while a restored item has not been lazy-loaded yet. */
  image: HTMLImageElement | null;
  /** Object URL for `image`; empty while not loaded. */
  url: string;
  /** Stable repository asset id; null when persistence is unavailable/failed. */
  assetId: string | null;
  loaded: boolean;
  name: string;
  width: number;
  height: number;
  timestampValue: string;
  addressLines: AddressLines;
}

interface PendingCandidate {
  file: File;
  name: string;
  timestampValue: string;
}

const MAX_QUEUE_SIZE = 20;

const ADDRESS_PLACEHOLDERS = [
  "Số nhà, tên đường",
  "Xã/Phường",
  "Thành phố",
] as const;

const INITIAL_ADDRESS_LINES: AddressLines = ["", "", ""];

/** Number of recent queue sessions rendered initially and added per "Xem thêm" click. */
const QUEUE_SESSIONS_PAGE_SIZE = 5;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/** Converts a Date to the local `YYYY-MM-DDTHH:mm:ss` value of a datetime-local input. */
function toDateTimeLocalValue(date: Date): string {
  return [
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
  ].join("T");
}

/** Parses a datetime-local value as local time; returns null when empty or invalid. */
function parseDateTimeLocalValue(value: string): Date | null {
  if (value === "") {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function buildDownloadFilename(timestamp: Date | null): string {
  if (!timestamp) {
    return "photo-timestamp.jpg";
  }

  const datePart = `${pad(timestamp.getFullYear(), 4)}${pad(timestamp.getMonth() + 1)}${pad(timestamp.getDate())}`;
  const timePart = `${pad(timestamp.getHours())}${pad(timestamp.getMinutes())}${pad(timestamp.getSeconds())}`;

  return `photo-timestamp-${datePart}-${timePart}.jpg`;
}

/** Flat ZIP entry names derived from each timestamp, with `-2`, `-3`… on collisions. */
function buildUniqueArchiveNames(
  timestamps: readonly (Date | null)[],
): string[] {
  const seen = new Map<string, number>();

  return timestamps.map((timestamp) => {
    const baseName = buildDownloadFilename(timestamp);
    const count = (seen.get(baseName) ?? 0) + 1;
    seen.set(baseName, count);

    if (count === 1) {
      return baseName;
    }

    const extensionIndex = baseName.lastIndexOf(".");
    return `${baseName.slice(0, extensionIndex)}-${count}${baseName.slice(extensionIndex)}`;
  });
}

/** Renders one queue item with its own timestamp and address lines onto `canvas`. */
function renderQueueItem(
  canvas: HTMLCanvasElement,
  item: QueueItem,
): void {
  if (!item.loaded || !item.image) {
    throw new Error("Ảnh chưa được tải.");
  }
  renderPhotoOverlay(
    canvas,
    item.image,
    parseDateTimeLocalValue(item.timestampValue),
    item.addressLines,
  );
}

function buildQueueSessionName(date: Date): string {
  return `Phiên hàng đợi ${toDateTimeLocalValue(date).replace("T", " ")}`;
}

function buildBatchSessionName(date: Date): string {
  return `Phiên batch ${toDateTimeLocalValue(date).replace("T", " ")}`;
}

function formatSessionUpdatedAt(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("vi-VN");
}

function replaceAddressLine(
  lines: AddressLines,
  index: number,
  value: string,
): AddressLines {
  const next: AddressLines = [lines[0], lines[1], lines[2]];
  next[index] = value;
  return next;
}

function buildPastedImageName(sequence: number, mimeType: string): string {
  const extension =
    mimeType === "image/jpeg"
      ? "jpg"
      : mimeType === "image/webp"
        ? "webp"
        : "png";

  return sequence === 1
    ? `pasted-image.${extension}`
    : `pasted-image-${sequence}.${extension}`;
}

function buildAddErrorMessage(
  skippedNonImages: readonly string[],
  failedToDecode: readonly string[],
  overLimit: readonly string[],
): string | null {
  const parts: string[] = [];

  if (skippedNonImages.length > 0) {
    parts.push(
      `Không phải tệp ảnh nên đã bỏ qua: ${skippedNonImages.join(", ")}.`,
    );
  }

  if (failedToDecode.length > 0) {
    parts.push(
      `Không đọc được ảnh nên đã bỏ qua: ${failedToDecode.join(", ")}.`,
    );
  }

  if (overLimit.length > 0) {
    parts.push(
      `Hàng đợi tối đa ${MAX_QUEUE_SIZE} ảnh; không thêm: ${overLimit.join(", ")}.`,
    );
  }

  return parts.length > 0 ? parts.join(" ") : null;
}

/** Loads a Blob/File through an object URL; revokes the URL when decoding fails. */
function decodeImageFile(
  file: Blob,
): Promise<{ image: HTMLImageElement; url: string } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      if (image.naturalWidth === 0 || image.naturalHeight === 0) {
        URL.revokeObjectURL(url);
        resolve(null);
        return;
      }

      resolve({ image, url });
    };

    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };

    image.src = url;
  });
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable
  );
}

function clipboardHasText(data: DataTransfer): boolean {
  const types = Array.from(data.types ?? []);

  if (types.includes("text/plain") || types.includes("text/html")) {
    return true;
  }

  return data.getData("text/plain") !== "";
}

function extractClipboardImageFiles(data: DataTransfer): File[] {
  const files: File[] = [];

  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        files.push(file);
      }
    }
  }

  if (files.length === 0) {
    for (const file of Array.from(data.files ?? [])) {
      if (file.type.startsWith("image/")) {
        files.push(file);
      }
    }
  }

  return files;
}

// ---------------------------------------------------------------------------
// Batch mode (TASK-002): numbered folders + Excel address mapping + schedule
// ---------------------------------------------------------------------------

type BatchUnmatchedSummary = { label: string; imageCount: number };

/** `webkitdirectory` is supported by browsers but missing from React's input typings. */
const BATCH_DIRECTORY_INPUT_PROPS = {
  webkitdirectory: "",
  directory: "",
} as unknown as InputHTMLAttributes<HTMLInputElement>;

interface BatchImage {
  id: string;
  name: string;
  archiveName: string;
  file: File;
  /** Stable repository asset id; null until the original Blob is persisted. */
  assetId: string | null;
  width: number | null;
  height: number | null;
  decodeError: string | null;
  /** Vietnam wall-clock `YYYY-MM-DDTHH:mm:ss`; empty means no timestamp line. */
  timestampValue: string;
}

interface BatchFolder {
  folderNumber: number;
  label: string;
  addressLines: AddressLines;
  /** True when Excel had no row for this folder number (address may be typed by hand). */
  missingAddress: boolean;
  images: BatchImage[];
}

interface BatchSettings {
  startValue: string;
  /** Gap ranges in whole seconds: intra-folder and inter-folder (min/max). */
  intraMinSeconds: string;
  intraMaxSeconds: string;
  interMinSeconds: string;
  interMaxSeconds: string;
  morningStart: string;
  morningEnd: string;
  afternoonStart: string;
  afternoonEnd: string;
}

interface BatchExcelInfo {
  fileName: string;
  sheetName: string;
  headerRowNumber: number;
  rowCount: number;
  duplicateStt: number[];
}

interface BatchExportError {
  folderNumber: number;
  imageName: string;
  reason: string;
}

interface BatchMissingAddressFolder {
  folderNumber: number;
  hasManualAddress: boolean;
}

interface BatchExportResult {
  totalImages: number;
  exportedCount: number;
  errors: BatchExportError[];
  missingAddressFolders: BatchMissingAddressFolder[];
  unmatchedGroups: BatchUnmatchedSummary[];
  archiveFileName: string | null;
}

function serializeBatchSettings(
  settings: BatchSettings,
): Record<string, unknown> {
  return {
    startValue: settings.startValue,
    intraMinSeconds: settings.intraMinSeconds,
    intraMaxSeconds: settings.intraMaxSeconds,
    interMinSeconds: settings.interMinSeconds,
    interMaxSeconds: settings.interMaxSeconds,
    morningStart: settings.morningStart,
    morningEnd: settings.morningEnd,
    afternoonStart: settings.afternoonStart,
    afternoonEnd: settings.afternoonEnd,
  };
}

function parseStoredBatchSettings(
  value: Record<string, unknown> | null | undefined,
): BatchSettings {
  const base = buildInitialBatchSettings();
  if (!value) {
    return base;
  }
  const pick = (key: keyof BatchSettings): string =>
    typeof value[key] === "string" ? (value[key] as string) : base[key];
  return {
    startValue: pick("startValue"),
    intraMinSeconds: pick("intraMinSeconds"),
    intraMaxSeconds: pick("intraMaxSeconds"),
    interMinSeconds: pick("interMinSeconds"),
    interMaxSeconds: pick("interMaxSeconds"),
    morningStart: pick("morningStart"),
    morningEnd: pick("morningEnd"),
    afternoonStart: pick("afternoonStart"),
    afternoonEnd: pick("afternoonEnd"),
  };
}

function serializeBatchExcelInfo(
  info: BatchExcelInfo,
): Record<string, unknown> {
  return {
    fileName: info.fileName,
    sheetName: info.sheetName,
    headerRowNumber: info.headerRowNumber,
    rowCount: info.rowCount,
    duplicateStt: [...info.duplicateStt],
  };
}

function parseStoredBatchExcelInfo(
  value: Record<string, unknown> | null | undefined,
): BatchExcelInfo | null {
  if (!value) {
    return null;
  }
  const text = (key: string): string =>
    typeof value[key] === "string" ? (value[key] as string) : "";
  const number = (key: string): number =>
    typeof value[key] === "number" ? (value[key] as number) : 0;
  return {
    fileName: text("fileName"),
    sheetName: text("sheetName"),
    headerRowNumber: number("headerRowNumber"),
    rowCount: number("rowCount"),
    duplicateStt: Array.isArray(value.duplicateStt)
      ? value.duplicateStt.filter(
          (entry): entry is number => typeof entry === "number",
        )
      : [],
  };
}

function buildInitialBatchSettings(): BatchSettings {
  return {
    startValue: "",
    intraMinSeconds: String(DEFAULT_INTRA_FOLDER_GAP_SECONDS.min),
    intraMaxSeconds: String(DEFAULT_INTRA_FOLDER_GAP_SECONDS.max),
    interMinSeconds: String(DEFAULT_INTER_FOLDER_GAP_SECONDS.min),
    interMaxSeconds: String(DEFAULT_INTER_FOLDER_GAP_SECONDS.max),
    morningStart: DEFAULT_WORK_WINDOWS[0].start,
    morningEnd: DEFAULT_WORK_WINDOWS[0].end,
    afternoonStart: DEFAULT_WORK_WINDOWS[1].start,
    afternoonEnd: DEFAULT_WORK_WINDOWS[1].end,
  };
}

/** Today's date in Vietnam at the default 08:45 start (called from event handlers only, never during SSR). */
function defaultBatchStartValue(): string {
  const todayVn = formatVietnamDateTimeLocal(Date.now()).slice(0, 10);
  return `${todayVn}T08:45:00`;
}

function clearInputValueOnClick(event: MouseEvent<HTMLInputElement>): void {
  // Clear the previous selection when the picker opens so choosing the same
  // folder/file again still fires onChange.
  event.currentTarget.value = "";
}

function parsePositiveNumberInput(value: string): number | null {
  const trimmed = value.trim().replace(",", ".");
  if (trimmed === "") {
    return null;
  }

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function replaceBatchAddresses(
  folders: BatchFolder[],
  mapping: Map<number, AddressLines> | null,
): BatchFolder[] {
  return folders.map((folder) => {
    const lines = mapping?.get(folder.folderNumber);
    return {
      ...folder,
      addressLines: lines
        ? ([lines[0], lines[1], lines[2]] as AddressLines)
        : (["", "", ""] as AddressLines),
      missingAddress: lines === undefined,
    };
  });
}

/**
 * Regenerates every image timestamp from the current settings. Undecodable
 * images are left out of the schedule (they get no timestamp and are not
 * exported). On invalid settings the previous timestamps are kept and an
 * error message is returned.
 */
function applyScheduleToFolders(
  folders: BatchFolder[],
  settings: BatchSettings,
): { folders: BatchFolder[]; error: string | null } {
  const start = parseVietnamDateTimeLocal(settings.startValue);
  if (!start) {
    return {
      folders,
      error: "Hãy chọn thời gian bắt đầu hợp lệ cho folder đầu tiên.",
    };
  }

  const intraMin = parsePositiveNumberInput(settings.intraMinSeconds);
  if (intraMin === null) {
    return {
      folders,
      error: "Khoảng cách tối thiểu trong folder phải là số giây lớn hơn 0.",
    };
  }
  const intraMax = parsePositiveNumberInput(settings.intraMaxSeconds);
  if (intraMax === null) {
    return {
      folders,
      error: "Khoảng cách tối đa trong folder phải là số giây lớn hơn 0.",
    };
  }
  if (intraMax < intraMin) {
    return {
      folders,
      error:
        "Khoảng cách tối đa trong folder phải lớn hơn hoặc bằng tối thiểu.",
    };
  }

  const interMin = parsePositiveNumberInput(settings.interMinSeconds);
  if (interMin === null) {
    return {
      folders,
      error: "Khoảng cách tối thiểu giữa folder phải là số giây lớn hơn 0.",
    };
  }
  const interMax = parsePositiveNumberInput(settings.interMaxSeconds);
  if (interMax === null) {
    return {
      folders,
      error: "Khoảng cách tối đa giữa folder phải là số giây lớn hơn 0.",
    };
  }
  if (interMax < interMin) {
    return {
      folders,
      error:
        "Khoảng cách tối đa giữa folder phải lớn hơn hoặc bằng tối thiểu.",
    };
  }

  const windowFields = [
    settings.morningStart,
    settings.morningEnd,
    settings.afternoonStart,
    settings.afternoonEnd,
  ];
  if (windowFields.some((value) => value.trim() === "")) {
    return {
      folders,
      error: "Vui lòng nhập đủ giờ bắt đầu và kết thúc cho cả hai khung giờ.",
    };
  }

  try {
    const schedule = generateBatchSchedule(
      folders.map((folder) => ({
        folderNumber: folder.folderNumber,
        imageCount: folder.images.filter((image) => image.decodeError === null)
          .length,
      })),
      {
        start,
        intraFolderGapSeconds: { min: intraMin, max: intraMax },
        interFolderGapSeconds: { min: interMin, max: interMax },
        windows: [
          { start: settings.morningStart, end: settings.morningEnd },
          { start: settings.afternoonStart, end: settings.afternoonEnd },
        ],
      },
    );
    const timestampsByFolder = new Map(
      schedule.map((entry) => [entry.folderNumber, entry.timestamps]),
    );

    const updated = folders.map((folder) => {
      const timestamps = timestampsByFolder.get(folder.folderNumber) ?? [];
      let cursor = 0;
      return {
        ...folder,
        images: folder.images.map((image) => {
          if (image.decodeError !== null) {
            return { ...image, timestampValue: "" };
          }
          const timestamp = timestamps[cursor];
          cursor += 1;
          return {
            ...image,
            timestampValue: timestamp
              ? formatVietnamDateTimeLocal(timestamp.getTime())
              : "",
          };
        }),
      };
    });

    return { folders: updated, error: null };
  } catch (cause) {
    return {
      folders,
      error:
        cause instanceof Error
          ? cause.message
          : "Không thể sinh thời gian từ thiết lập hiện tại.",
    };
  }
}

async function decodeWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, () => runWorker()),
  );
  return results;
}

function describeBatchExportError(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.message === "Thời gian không hợp lệ.") {
      return cause.message;
    }
    if (cause.message.startsWith("Không đọc được ảnh")) {
      return cause.message;
    }
  }

  return "Không thể vẽ hoặc mã hóa ảnh.";
}

function QueueOverlayEditor() {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Form values used only while the queue is empty; once an item is added,
  // the form edits the selected item's own timestamp and address lines.
  const [draftTimestampValue, setDraftTimestampValue] = useState("");
  const [draftAddressLines, setDraftAddressLines] =
    useState<AddressLines>(INITIAL_ADDRESS_LINES);
  const [error, setError] = useState<string | null>(null);
  const [addReport, setAddReport] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isCopying, setIsCopying] = useState(false);
  const [isBatchExporting, setIsBatchExporting] = useState(false);
  const [isBatchCopying, setIsBatchCopying] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    action: "export" | "copy";
    done: number;
    total: number;
  } | null>(null);
  const [batchStatus, setBatchStatus] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [recentQueueSessions, setRecentQueueSessions] = useState<
    SessionRecord[]
  >([]);
  const [visibleQueueSessionCount, setVisibleQueueSessionCount] = useState(
    QUEUE_SESSIONS_PAGE_SIZE,
  );
  const [queueSessionError, setQueueSessionError] = useState<string | null>(
    null,
  );
  const [storageUnavailable, setStorageUnavailable] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const itemsRef = useRef<QueueItem[]>([]);
  const selectedIdRef = useRef<string | null>(null);
  const draftAddressRef = useRef<AddressLines>(INITIAL_ADDRESS_LINES);
  const isMountedRef = useRef(false);
  const nextItemIdRef = useRef(1);
  const pastedSequenceRef = useRef(0);
  const addChainRef = useRef<Promise<void>>(Promise.resolve());
  const activeSessionIdRef = useRef<string | null>(null);
  const storageUnavailableRef = useRef(false);
  const autosaveTimerRef = useRef<number | null>(null);
  const pendingAutosaveItemIdRef = useRef<string | null>(null);
  const loadingQueueItemRef = useRef<Map<string, Promise<QueueItem | null>>>(
    new Map(),
  );

  // Revoke every remaining object URL when the editor unmounts, and ignore
  // decode callbacks that finish afterwards.
  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      for (const item of itemsRef.current) {
        if (item.url) {
          URL.revokeObjectURL(item.url);
        }
      }
      itemsRef.current = [];
    };
  }, []);

  function setActiveSession(sessionId: string | null) {
    activeSessionIdRef.current = sessionId;
    setActiveSessionId(sessionId);
  }

  function reportStorageError(
    cause: unknown,
    options: { sessionSection?: boolean } = {},
  ): void {
    if (
      cause instanceof SessionStorageError &&
      cause.kind === "unavailable"
    ) {
      storageUnavailableRef.current = true;
      if (isMountedRef.current) {
        setStorageUnavailable(true);
        if (options.sessionSection) {
          setQueueSessionError(null);
        }
      }
      return;
    }

    const message =
      cause instanceof SessionStorageError
        ? cause.message
        : "Không lưu được dữ liệu. Vui lòng thử lại.";
    if (!isMountedRef.current) {
      return;
    }
    if (options.sessionSection) {
      setQueueSessionError(message);
    } else {
      setError(message);
    }
  }

  const refreshQueueSessions = useCallback(async () => {
    try {
      const sessions = await listSessions();
      if (!isMountedRef.current) {
        return;
      }
      setRecentQueueSessions(
        sessions.filter((session) => session.kind === "queue"),
      );
      setQueueSessionError(null);
    } catch (cause) {
      reportStorageError(cause, { sessionSection: true });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    listSessions()
      .then((sessions) => {
        if (cancelled || !isMountedRef.current) {
          return;
        }
        setRecentQueueSessions(
          sessions.filter((session) => session.kind === "queue"),
        );
        setQueueSessionError(null);
      })
      .catch((cause: unknown) => {
        if (cancelled || !isMountedRef.current) {
          return;
        }
        if (
          cause instanceof SessionStorageError &&
          cause.kind === "unavailable"
        ) {
          storageUnavailableRef.current = true;
          setStorageUnavailable(true);
        } else {
          setQueueSessionError(
            cause instanceof SessionStorageError
              ? cause.message
              : "Không đọc được danh sách phiên đã lưu.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function saveEditForItem(itemId: string): Promise<void> {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || storageUnavailableRef.current) {
      return;
    }
    const index = itemsRef.current.findIndex((item) => item.id === itemId);
    const item = itemsRef.current[index];
    if (!item?.assetId) {
      return;
    }
    try {
      await upsertEdit({
        sessionId,
        assetId: item.assetId,
        order: index,
        folderNumber: null,
        timestampValue: item.timestampValue,
        addressLines: [
          item.addressLines[0],
          item.addressLines[1],
          item.addressLines[2],
        ],
      });
    } catch (cause) {
      console.error("Autosaving queue metadata failed:", cause);
      reportStorageError(cause);
    }
  }

  function scheduleAutosave(itemId: string): void {
    if (!activeSessionIdRef.current || storageUnavailableRef.current) {
      return;
    }
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    pendingAutosaveItemIdRef.current = itemId;
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      const pendingId = pendingAutosaveItemIdRef.current;
      pendingAutosaveItemIdRef.current = null;
      if (pendingId) {
        void saveEditForItem(pendingId);
      }
    }, 400);
  }

  async function flushAutosave(): Promise<void> {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const pendingId = pendingAutosaveItemIdRef.current;
    pendingAutosaveItemIdRef.current = null;
    if (pendingId) {
      await saveEditForItem(pendingId);
    }
  }

  async function loadQueueItemById(
    itemId: string,
  ): Promise<QueueItem | null> {
    const existing = loadingQueueItemRef.current.get(itemId);
    if (existing) {
      return existing;
    }

    const promise = (async (): Promise<QueueItem | null> => {
      try {
        const current = itemsRef.current.find((item) => item.id === itemId);
        if (!current) {
          return null;
        }
        if (current.loaded && current.image) {
          return current;
        }
        if (!current.assetId) {
          return null;
        }

        const asset = await getAsset(current.assetId);
        if (!asset) {
          return null;
        }
        const decoded = await decodeImageFile(asset.blob);
        if (!decoded) {
          return null;
        }

        const latest = itemsRef.current.find((item) => item.id === itemId);
        if (!latest) {
          URL.revokeObjectURL(decoded.url);
          return null;
        }
        if (latest.loaded && latest.image) {
          URL.revokeObjectURL(decoded.url);
          return latest;
        }

        const loadedItem: QueueItem = {
          ...latest,
          image: decoded.image,
          url: decoded.url,
          loaded: true,
          width: latest.width || decoded.image.naturalWidth,
          height: latest.height || decoded.image.naturalHeight,
        };
        const next = itemsRef.current.map((item) =>
          item.id === itemId ? loadedItem : item,
        );
        itemsRef.current = next;
        if (isMountedRef.current) {
          setItems(next);
        }
        return loadedItem;
      } catch (cause) {
        console.error("Lazy-loading queue image failed:", cause);
        reportStorageError(cause);
        return null;
      } finally {
        loadingQueueItemRef.current.delete(itemId);
      }
    })();

    loadingQueueItemRef.current.set(itemId, promise);
    return promise;
  }

  function releaseLoadedQueueItem(itemId: string): void {
    if (selectedIdRef.current === itemId) {
      return;
    }
    const current = itemsRef.current.find((item) => item.id === itemId);
    if (!current?.loaded) {
      return;
    }
    if (current.url) {
      URL.revokeObjectURL(current.url);
    }
    const next = itemsRef.current.map((item) =>
      item.id === itemId
        ? { ...item, image: null, url: "", loaded: false }
        : item,
    );
    itemsRef.current = next;
    if (isMountedRef.current) {
      setItems(next);
    }
  }

  async function persistAcceptedQueueItems(
    entries: readonly { itemId: string; file: File; name: string }[],
  ): Promise<void> {
    if (entries.length === 0 || storageUnavailableRef.current) {
      return;
    }

    let createdSessionId: string | null = null;
    if (!activeSessionIdRef.current) {
      try {
        const session = await createSession({
          kind: "queue",
          name: buildQueueSessionName(new Date()),
        });
        createdSessionId = session.id;
        setActiveSession(session.id);
      } catch (cause) {
        console.error("Creating queue session failed:", cause);
        reportStorageError(cause);
        return;
      }
    }

    const sessionId = activeSessionIdRef.current;
    if (!sessionId) {
      return;
    }

    let persistedAny = false;
    for (const entry of entries) {
      if (storageUnavailableRef.current || !isMountedRef.current) {
        break;
      }
      const existing = itemsRef.current.find(
        (item) => item.id === entry.itemId,
      );
      if (!existing || existing.assetId) {
        continue;
      }

      const assetId = newSessionId();
      try {
        await saveAsset({
          assetId,
          blob: entry.file,
          mimeType: entry.file.type || "application/octet-stream",
          fileName: entry.name,
          size: entry.file.size,
          width: existing.width,
          height: existing.height,
          kind: "image",
          createdAt: new Date().toISOString(),
        });
      } catch (cause) {
        console.error("Persisting queue image failed:", cause);
        reportStorageError(cause);
        break;
      }

      // Link the in-memory item as soon as its asset exists so later edits
      // can autosave and removal can delete its edit record.
      const linkedItems = itemsRef.current.map((item) =>
        item.id === entry.itemId ? { ...item, assetId } : item,
      );
      itemsRef.current = linkedItems;
      if (isMountedRef.current) {
        setItems(linkedItems);
      }

      const latestIndex = itemsRef.current.findIndex(
        (item) => item.id === entry.itemId,
      );
      const latest = itemsRef.current[latestIndex];
      if (!latest) {
        continue;
      }
      try {
        await upsertEdit({
          sessionId,
          assetId,
          order: latestIndex,
          folderNumber: null,
          timestampValue: latest.timestampValue,
          addressLines: [
            latest.addressLines[0],
            latest.addressLines[1],
            latest.addressLines[2],
          ],
        });
        persistedAny = true;
      } catch (cause) {
        console.error("Persisting queue edit failed:", cause);
        reportStorageError(cause);
        break;
      }
    }

    if (
      !persistedAny &&
      createdSessionId !== null &&
      activeSessionIdRef.current === createdSessionId
    ) {
      // Nothing was linked into the just-created session (e.g. quota on the
      // first asset): remove it so it does not appear as a valid empty
      // session in Recent Sessions. The queue itself stays usable in memory.
      try {
        await deleteSession(createdSessionId);
        setActiveSession(null);
      } catch {
        // Best-effort cleanup; the storage error was already reported.
      }
    }

    if (persistedAny && activeSessionIdRef.current === sessionId) {
      try {
        await updateSession(sessionId, {
          imageCount: itemsRef.current.length,
        });
      } catch (cause) {
        reportStorageError(cause);
      }
      await refreshQueueSessions();
    }
  }

  const addImages = useCallback(
    (files: File[], source: AddImagesSource) => {
      if (files.length === 0) {
        return;
      }

      // A new add operation replaces the previous add report.
      setAddReport(null);

      // Snapshot the selected item's address now when the queue is non-empty.
      // While the queue is empty, the draft address is re-read at commit time
      // so keystrokes typed during an in-flight decode are not lost.
      const selected =
        itemsRef.current.find((item) => item.id === selectedIdRef.current) ??
        null;
      const addressSnapshotFromSelected: AddressLines | null = selected
        ? [...selected.addressLines]
        : null;
      // addImages only runs from user events (file picker, drop, paste).
      // eslint-disable-next-line react-hooks/purity
      const now = Date.now();
      const pasteTimestamp = toDateTimeLocalValue(new Date(now));
      const candidates: PendingCandidate[] = [];
      const skippedNonImages: string[] = [];

      for (const file of files) {
        if (!file.type.startsWith("image/")) {
          skippedNonImages.push(file.name || "tệp không tên");
          continue;
        }

        let name = file.name || "image";
        let timestampValue: string;

        if (source === "paste") {
          pastedSequenceRef.current += 1;
          name = buildPastedImageName(pastedSequenceRef.current, file.type);
          timestampValue = pasteTimestamp;
        } else {
          timestampValue = toDateTimeLocalValue(
            new Date(file.lastModified > 0 ? file.lastModified : now),
          );
        }

        candidates.push({ file, name, timestampValue });
      }

      // Serialize batches so queue ordering and the 20-item cap stay stable,
      // while decoding files within a batch in parallel.
      addChainRef.current = addChainRef.current
        .then(async () => {
          const decoded = await Promise.all(
            candidates.map(async (candidate) => ({
              candidate,
              result: await decodeImageFile(candidate.file),
            })),
          );

          if (!isMountedRef.current) {
            for (const entry of decoded) {
              if (entry.result) {
                URL.revokeObjectURL(entry.result.url);
              }
            }
            return;
          }

          const resolvedAddressLines: AddressLines =
            addressSnapshotFromSelected ?? [...draftAddressRef.current];
          let remainingSlots = Math.max(
            0,
            MAX_QUEUE_SIZE - itemsRef.current.length,
          );
          const accepted: QueueItem[] = [];
          const persistEntries: {
            itemId: string;
            file: File;
            name: string;
          }[] = [];
          const failedToDecode: string[] = [];
          const overLimit: string[] = [];

          for (const entry of decoded) {
            if (!entry.result) {
              failedToDecode.push(entry.candidate.name);
              continue;
            }

            if (remainingSlots <= 0) {
              overLimit.push(entry.candidate.name);
              URL.revokeObjectURL(entry.result.url);
              continue;
            }

            remainingSlots -= 1;
            const itemId = `photo-${nextItemIdRef.current++}`;
            accepted.push({
              id: itemId,
              image: entry.result.image,
              url: entry.result.url,
              assetId: null,
              loaded: true,
              name: entry.candidate.name,
              width: entry.result.image.naturalWidth,
              height: entry.result.image.naturalHeight,
              timestampValue: entry.candidate.timestampValue,
              addressLines: [...resolvedAddressLines],
            });
            persistEntries.push({
              itemId,
              file: entry.candidate.file,
              name: entry.candidate.name,
            });
          }

          if (accepted.length > 0) {
            const nextItems = [...itemsRef.current, ...accepted];
            itemsRef.current = nextItems;
            setItems(nextItems);

            const lastAccepted = accepted[accepted.length - 1];
            selectedIdRef.current = lastAccepted.id;
            setSelectedId(lastAccepted.id);
            setCopyStatus(null);
          }

          setAddReport(
            buildAddErrorMessage(skippedNonImages, failedToDecode, overLimit),
          );
          setError(null);

          await persistAcceptedQueueItems(persistEntries);
        })
        .catch((cause) => {
          console.error("Adding images failed:", cause);
          if (isMountedRef.current) {
            setError("Không thể thêm ảnh. Hãy thử lại.");
          }
        });
    },
    // persistAcceptedQueueItems only uses refs/stable setters (see its body).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Paste images from the clipboard, but never hijack text pasted into a field.
  useEffect(() => {
    function handlePaste(event: ClipboardEvent) {
      const clipboardData = event.clipboardData;
      if (!clipboardData) {
        return;
      }

      const imageFiles = extractClipboardImageFiles(clipboardData);
      if (imageFiles.length === 0) {
        return;
      }

      if (isTextEntryTarget(event.target) && clipboardHasText(clipboardData)) {
        return;
      }

      event.preventDefault();
      addImages(imageFiles, "paste");
    }

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [addImages]);

  const selectedItem =
    items.find((item) => item.id === selectedId) ?? null;
  const photo = selectedItem;
  const timestampValue = selectedItem
    ? selectedItem.timestampValue
    : draftTimestampValue;
  const addressLines = selectedItem
    ? selectedItem.addressLines
    : draftAddressLines;

  const parsedTimestamp = parseDateTimeLocalValue(timestampValue);
  const formattedTimestamp = parsedTimestamp
    ? formatTimestamp(parsedTimestamp)
    : null;

  const selectedItemId = selectedItem?.id ?? null;
  const selectedItemLoaded = selectedItem?.loaded ?? false;
  const selectedItemAssetId = selectedItem?.assetId ?? null;

  // Only the selected restored image is fetched/decoded; other queue items
  // stay as metadata placeholders until selected or exported.
  useEffect(() => {
    if (!selectedItemId || selectedItemLoaded || !selectedItemAssetId) {
      return;
    }
    let cancelled = false;
    void loadQueueItemById(selectedItemId).then((loadedItem) => {
      if (!cancelled && !loadedItem && isMountedRef.current) {
        setError(
          "Không đọc được ảnh đã lưu để xem trước. Hãy thử chọn ảnh khác hoặc nhập lại ảnh.",
        );
      }
    });
    return () => {
      cancelled = true;
    };
    // loadQueueItemById reads the latest item from itemsRef, so selection
    // identity + load state are the only meaningful triggers here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedItemId, selectedItemLoaded, selectedItemAssetId]);

  // Real-time preview: coalesce redraws into the next animation frame whenever
  // the selected photo or any of its text fields changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !photo || !photo.loaded || !photo.image) {
      return;
    }

    const image = photo.image;
    const frameId = window.requestAnimationFrame(() => {
      try {
        renderPhotoOverlay(
          canvas,
          image,
          parseDateTimeLocalValue(photo.timestampValue),
          photo.addressLines,
        );
      } catch (cause) {
        console.error("Preview rendering failed:", cause);
        setError(
          "Không thể vẽ ảnh xem trước. Hãy thử ảnh khác hoặc ảnh có kích thước nhỏ hơn.",
        );
      }
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [photo]);

  function updateItems(updater: (previous: QueueItem[]) => QueueItem[]) {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
  }

  function selectItem(id: string | null) {
    selectedIdRef.current = id;
    setSelectedId(id);
  }

  function handleFileInputClick(event: MouseEvent<HTMLInputElement>) {
    // Clear the previous selection when the picker opens so choosing the same
    // file again still fires onChange. The filename stays visible after pick.
    event.currentTarget.value = "";
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    addImages(files, "file");
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!Array.from(event.dataTransfer.types ?? []).includes("Files")) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    const relatedTarget =
      event.relatedTarget instanceof Node ? event.relatedTarget : null;

    if (event.currentTarget.contains(relatedTarget)) {
      return;
    }

    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    setIsDragging(false);
    const files = Array.from(event.dataTransfer.files ?? []);

    if (files.length === 0) {
      return;
    }

    event.preventDefault();
    addImages(files, "file");
  }

  function handleSelect(id: string) {
    selectItem(id);
    setCopyStatus(null);
  }

  function handleRemove(id: string) {
    if (isBatchExporting || isBatchCopying) {
      return;
    }

    const index = itemsRef.current.findIndex((item) => item.id === id);
    if (index === -1) {
      return;
    }

    const removed = itemsRef.current[index];
    if (removed.url) {
      URL.revokeObjectURL(removed.url);
    }
    if (pendingAutosaveItemIdRef.current === id) {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      pendingAutosaveItemIdRef.current = null;
    }

    const next = itemsRef.current.filter((item) => item.id !== id);
    itemsRef.current = next;
    setItems(next);
    setError(null);
    setCopyStatus(null);

    if (selectedIdRef.current === id) {
      const neighbour = next[index] ?? next[index - 1] ?? null;
      selectItem(neighbour ? neighbour.id : null);
    }

    if (next.length === 0) {
      // Keep the last visible values on the empty form.
      draftAddressRef.current = removed.addressLines;
      setDraftAddressLines(removed.addressLines);
      setDraftTimestampValue(removed.timestampValue);
    }

    const sessionId = activeSessionIdRef.current;
    if (sessionId && removed.assetId && !storageUnavailableRef.current) {
      const removedAssetId = removed.assetId;
      const removedIndex = index;
      void (async () => {
        try {
          await deleteEdit(sessionId, removedAssetId);
          // Renumber the edits that followed the removed image so stored
          // order matches the visible queue order again.
          for (
            let order = removedIndex;
            order < itemsRef.current.length;
            order += 1
          ) {
            const shifted = itemsRef.current[order];
            if (!shifted?.assetId) {
              continue;
            }
            await upsertEdit({
              sessionId,
              assetId: shifted.assetId,
              order,
              folderNumber: null,
              timestampValue: shifted.timestampValue,
              addressLines: [
                shifted.addressLines[0],
                shifted.addressLines[1],
                shifted.addressLines[2],
              ],
            });
          }
          await updateSession(sessionId, {
            imageCount: itemsRef.current.length,
          });
          await refreshQueueSessions();
        } catch (cause) {
          console.error("Removing queue edit failed:", cause);
          reportStorageError(cause);
        }
      })();
    }
  }

  function handleTimestampChange(event: ChangeEvent<HTMLInputElement>) {
    const value = event.target.value;
    setError(null);
    setCopyStatus(null);

    const id = selectedIdRef.current;
    if (id === null) {
      setDraftTimestampValue(value);
      return;
    }

    updateItems((previous) =>
      previous.map((item) =>
        item.id === id ? { ...item, timestampValue: value } : item,
      ),
    );
    if (itemsRef.current.find((item) => item.id === id)?.assetId) {
      scheduleAutosave(id);
    }
  }

  function handleAddressChange(index: number, value: string) {
    setError(null);
    setCopyStatus(null);

    const id = selectedIdRef.current;
    if (id === null) {
      const next = replaceAddressLine(
        draftAddressRef.current,
        index,
        value,
      );
      draftAddressRef.current = next;
      setDraftAddressLines(next);
      return;
    }

    updateItems((previous) =>
      previous.map((item) =>
        item.id === id
          ? {
              ...item,
              addressLines: replaceAddressLine(item.addressLines, index, value),
            }
          : item,
      ),
    );
    if (itemsRef.current.find((item) => item.id === id)?.assetId) {
      scheduleAutosave(id);
    }
  }

  async function handleOpenQueueSession(sessionId: string) {
    if (isExporting || isCopying || isBatchExporting || isBatchCopying) {
      return;
    }
    await flushAutosave();

    try {
      const edits = await listEdits(sessionId);
      const restored: QueueItem[] = [];
      for (const edit of edits) {
        const asset = await getAsset(edit.assetId);
        restored.push({
          id: `photo-${nextItemIdRef.current++}`,
          image: null,
          url: "",
          assetId: edit.assetId,
          loaded: false,
          name: asset?.fileName ?? "Ảnh đã lưu",
          width: asset?.width ?? 0,
          height: asset?.height ?? 0,
          timestampValue: edit.timestampValue,
          addressLines: [
            edit.addressLines[0],
            edit.addressLines[1],
            edit.addressLines[2],
          ],
        });
      }

      for (const item of itemsRef.current) {
        if (item.url) {
          URL.revokeObjectURL(item.url);
        }
      }
      itemsRef.current = restored;
      setItems(restored);
      setActiveSession(sessionId);
      const first = restored[0] ?? null;
      selectedIdRef.current = first ? first.id : null;
      setSelectedId(first ? first.id : null);
      setError(null);
      setCopyStatus(null);
      setQueueSessionError(null);
    } catch (cause) {
      console.error("Opening queue session failed:", cause);
      reportStorageError(cause, { sessionSection: true });
    }
  }

  async function handleNewQueueSession() {
    if (isExporting || isCopying || isBatchExporting || isBatchCopying) {
      return;
    }
    await flushAutosave();

    for (const item of itemsRef.current) {
      if (item.url) {
        URL.revokeObjectURL(item.url);
      }
    }
    if (selectedItem) {
      draftAddressRef.current = selectedItem.addressLines;
      setDraftAddressLines(selectedItem.addressLines);
      setDraftTimestampValue(selectedItem.timestampValue);
    }
    itemsRef.current = [];
    setItems([]);
    selectedIdRef.current = null;
    setSelectedId(null);
    setActiveSession(null);
    setError(null);
    setCopyStatus(null);
  }

  async function handleDeleteQueueSession(sessionId: string) {
    if (isExporting || isCopying || isBatchExporting || isBatchCopying) {
      return;
    }
    await flushAutosave();

    try {
      const isActive = activeSessionIdRef.current === sessionId;
      await deleteSession(sessionId);
      if (isActive) {
        for (const item of itemsRef.current) {
          if (item.url) {
            URL.revokeObjectURL(item.url);
          }
        }
        if (selectedItem) {
          draftAddressRef.current = selectedItem.addressLines;
          setDraftAddressLines(selectedItem.addressLines);
          setDraftTimestampValue(selectedItem.timestampValue);
        }
        itemsRef.current = [];
        setItems([]);
        selectedIdRef.current = null;
        setSelectedId(null);
        setActiveSession(null);
      }
      setQueueSessionError(null);
      await refreshQueueSessions();
    } catch (cause) {
      console.error("Deleting queue session failed:", cause);
      reportStorageError(cause, { sessionSection: true });
    }
  }

  async function handleRenameQueueSession(
    sessionId: string,
    rawName: string,
  ) {
    const name = rawName.trim();
    const current = recentQueueSessions.find((s) => s.id === sessionId);
    if (!name || !current || name === current.name) {
      return;
    }
    try {
      await updateSession(sessionId, { name });
      setQueueSessionError(null);
      await refreshQueueSessions();
    } catch (cause) {
      console.error("Renaming queue session failed:", cause);
      reportStorageError(cause, { sessionSection: true });
    }
  }

  async function handleDownload() {
    const canvas = canvasRef.current;
    const item = photo;

    if (!canvas || !item || isExporting || isCopying) {
      return;
    }

    setIsExporting(true);
    setError(null);

    try {
      const loadedItem = await loadQueueItemById(item.id);
      if (!loadedItem?.image) {
        setError(
          "Không đọc được ảnh đã lưu để xuất JPG. Hãy thử chọn ảnh khác hoặc nhập lại ảnh.",
        );
        return;
      }
      // Redraw synchronously so the export always reflects the latest inputs,
      // even if the preview's animation frame has not run yet.
      renderPhotoOverlay(
        canvas,
        loadedItem.image,
        parseDateTimeLocalValue(loadedItem.timestampValue),
        loadedItem.addressLines,
      );

      const blob = await canvasToJpegBlob(canvas);
      const downloadUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");

      anchor.href = downloadUrl;
      anchor.download = buildDownloadFilename(
        parseDateTimeLocalValue(loadedItem.timestampValue),
      );
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    } catch (cause) {
      console.error("JPEG export failed:", cause);
      setError("Xuất JPG thất bại. Hãy thử lại.");
    } finally {
      setIsExporting(false);
    }
  }

  async function handleCopy() {
    const canvas = canvasRef.current;
    const item = photo;

    if (!canvas || !item || isCopying || isExporting) {
      return;
    }

    if (
      typeof ClipboardItem === "undefined" ||
      typeof navigator.clipboard?.write !== "function"
    ) {
      setCopyStatus(null);
      setError(
        "Trình duyệt này không hỗ trợ sao chép ảnh vào clipboard. Hãy tải ảnh JPG hoặc dùng trình duyệt khác.",
      );
      return;
    }

    setIsCopying(true);
    setError(null);
    setCopyStatus(null);

    try {
      const loadedItem = await loadQueueItemById(item.id);
      if (!loadedItem?.image) {
        setError(
          "Không đọc được ảnh đã lưu để sao chép. Hãy thử chọn ảnh khác hoặc nhập lại ảnh.",
        );
        return;
      }
      // Render the selected item with its own overlay before encoding.
      renderPhotoOverlay(
        canvas,
        loadedItem.image,
        parseDateTimeLocalValue(loadedItem.timestampValue),
        loadedItem.addressLines,
      );

      const blob = await canvasToPngBlob(canvas);
      const clipboardItem = new ClipboardItem({ [PNG_MIME_TYPE]: blob });
      await navigator.clipboard.write([clipboardItem]);
      setCopyStatus("Đã sao chép ảnh PNG có overlay vào clipboard.");
    } catch (cause) {
      console.error("Clipboard copy failed:", cause);
      if (
        cause instanceof DOMException &&
        (cause.name === "NotAllowedError" || cause.name === "SecurityError")
      ) {
        setError(
          "Trình duyệt từ chối quyền ghi clipboard. Hãy cấp quyền clipboard cho trang này hoặc tải ảnh JPG.",
        );
      } else {
        setError(
          "Sao chép ảnh vào clipboard thất bại. Hãy thử lại hoặc tải ảnh JPG.",
        );
      }
    } finally {
      setIsCopying(false);
    }
  }

  async function handleBatchDownload() {
    if (isExporting || isCopying || isBatchExporting || isBatchCopying) {
      return;
    }

    const snapshot = itemsRef.current.slice();
    if (snapshot.length === 0) {
      return;
    }

    setIsBatchExporting(true);
    setBatchError(null);
    setBatchStatus(null);
    setBatchProgress({ action: "export", done: 0, total: snapshot.length });

    // One offscreen canvas reused for every image; the preview canvas is untouched.
    const canvas = document.createElement("canvas");
    const archiveNames = buildUniqueArchiveNames(
      snapshot.map((item) => parseDateTimeLocalValue(item.timestampValue)),
    );
    const archiveFileName = "photo-overlay-batch.zip";
    const failedNames: string[] = [];
    let exportedCount = 0;

    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();

      for (let index = 0; index < snapshot.length; index += 1) {
        if (!isMountedRef.current) {
          return;
        }

        const item = snapshot[index];

        try {
          const loadedItem = await loadQueueItemById(item.id);
          if (!loadedItem) {
            throw new Error(`Không đọc được ảnh đã lưu: ${item.name}`);
          }
          renderQueueItem(canvas, loadedItem);
          const blob = await canvasToJpegBlob(canvas);
          zip.file(archiveNames[index], blob);
          exportedCount += 1;
          if (!item.loaded) {
            releaseLoadedQueueItem(item.id);
          }
        } catch (cause) {
          console.error("Queue image export failed:", cause);
          failedNames.push(item.name);
        }

        if (isMountedRef.current) {
          setBatchProgress({
            action: "export",
            done: index + 1,
            total: snapshot.length,
          });
        }
        // Yield between images so the progress indicator can repaint.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 0);
        });
      }

      if (!isMountedRef.current) {
        return;
      }

      if (exportedCount === 0) {
        setBatchError(
          `Không xuất được ảnh nào trong ${snapshot.length} ảnh. Ảnh lỗi (${failedNames.length}): ${failedNames.join(", ")}.`,
        );
        return;
      }

      const zipBlob = await zip.generateAsync({ type: "blob" });
      if (!isMountedRef.current) {
        return;
      }

      const downloadUrl = URL.createObjectURL(zipBlob);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = archiveFileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);

      setBatchStatus(
        `Đã xuất ${exportedCount}/${snapshot.length} ảnh vào ${archiveFileName}.`,
      );
      if (failedNames.length > 0) {
        setBatchError(
          `Không xuất được ${failedNames.length} ảnh: ${failedNames.join(", ")}.`,
        );
      }
    } catch (cause) {
      console.error("Queue ZIP export failed:", cause);
      if (isMountedRef.current) {
        setBatchError("Xuất ZIP thất bại. Hãy thử lại.");
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (isMountedRef.current) {
        setIsBatchExporting(false);
        setBatchProgress(null);
      }
    }
  }

  async function handleBatchCopy() {
    if (isExporting || isCopying || isBatchExporting || isBatchCopying) {
      return;
    }

    const snapshot = itemsRef.current.slice();
    if (snapshot.length === 0) {
      return;
    }

    // Browsers only accept one image per clipboard.write(), so batch copy
    // is only offered for a single-item queue.
    if (snapshot.length > 1) {
      setBatchStatus(null);
      setBatchError(
        "Trình duyệt chỉ cho phép sao chép một ảnh vào clipboard mỗi lần. Hãy dùng Tải tất cả (ZIP) để xuất toàn bộ hàng đợi.",
      );
      return;
    }

    if (
      typeof ClipboardItem === "undefined" ||
      typeof navigator.clipboard?.write !== "function"
    ) {
      setBatchStatus(null);
      setBatchError(
        "Trình duyệt này không hỗ trợ sao chép ảnh vào clipboard. Hãy dùng nút Tải tất cả để tải ZIP hoặc dùng trình duyệt khác.",
      );
      return;
    }

    setIsBatchCopying(true);
    setBatchError(null);
    setBatchStatus(null);
    setBatchProgress({ action: "copy", done: 0, total: snapshot.length });

    // One offscreen canvas reused for every image; the preview canvas is untouched.
    const canvas = document.createElement("canvas");
    const failedNames: string[] = [];
    const renderedBlobs: Blob[] = [];

    // One deferred PNG promise per image, so clipboard.write() below can be
    // called synchronously (inside the click's transient activation window)
    // while the images are still rendered sequentially afterwards.
    const deferreds = snapshot.map(() => {
      let resolveBlob!: (blob: Blob) => void;
      let rejectBlob!: (cause: unknown) => void;
      const promise = new Promise<Blob>((resolve, reject) => {
        resolveBlob = resolve;
        rejectBlob = reject;
      });
      // The browser may drop/reject an item (e.g. when another image fails);
      // this no-op handler keeps rejections from going unhandled while the
      // ClipboardItem / clipboard.write() still observe the original promise.
      promise.catch(() => undefined);
      return { promise, resolve: resolveBlob, reject: rejectBlob };
    });

    let writePromise: Promise<void>;
    try {
      const clipboardItems = deferreds.map(
        (deferred) =>
          new ClipboardItem({ [PNG_MIME_TYPE]: deferred.promise }),
      );
      // Must stay synchronous and before any await/render below, otherwise
      // the browser rejects the write as outside transient activation.
      writePromise = navigator.clipboard.write(clipboardItems);
    } catch (cause) {
      writePromise = Promise.reject(cause);
    }
    // Handle now (awaited after rendering); prevents an unhandled rejection
    // if the write settles while rendering is still in progress.
    writePromise.catch(() => undefined);

    try {
      for (let index = 0; index < snapshot.length; index += 1) {
        if (!isMountedRef.current) {
          // Reject this and all remaining deferreds so clipboard.write()
          // settles instead of hanging on promises that will never resolve.
          for (let rest = index; rest < deferreds.length; rest += 1) {
            deferreds[rest].reject(new Error("Batch copy cancelled."));
          }
          return;
        }

        const item = snapshot[index];
        const deferred = deferreds[index];

        try {
          const loadedItem = await loadQueueItemById(item.id);
          if (!loadedItem) {
            throw new Error(`Không đọc được ảnh đã lưu: ${item.name}`);
          }
          renderQueueItem(canvas, loadedItem);
          const blob = await canvasToPngBlob(canvas);
          renderedBlobs.push(blob);
          deferred.resolve(blob);
        } catch (cause) {
          console.error("Queue image clipboard render failed:", cause);
          failedNames.push(item.name);
          deferred.reject(cause);
        }

        if (isMountedRef.current) {
          setBatchProgress({
            action: "copy",
            done: index + 1,
            total: snapshot.length,
          });
        }
        // Yield between images so the progress indicator can repaint.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 0);
        });
      }

      if (!isMountedRef.current) {
        return;
      }

      if (renderedBlobs.length === 0) {
        // Consume the write result (it rejects via the failed deferreds);
        // the per-image errors are reported here.
        await writePromise.catch(() => undefined);
        setBatchError(
          `Không sao chép được ảnh nào trong ${snapshot.length} ảnh. Ảnh lỗi (${failedNames.length}): ${failedNames.join(", ")}. Hãy dùng nút Tải tất cả để tải ZIP.`,
        );
        return;
      }

      try {
        await writePromise;
      } catch (cause) {
        // One rejected deferred rejects the whole write; retry once with
        // only the ClipboardItems whose PNG rendered successfully.
        console.error("Batch clipboard copy failed:", cause);
        try {
          await navigator.clipboard.write(
            renderedBlobs.map(
              (blob) => new ClipboardItem({ [PNG_MIME_TYPE]: blob }),
            ),
          );
        } catch (retryCause) {
          console.error("Batch clipboard copy retry failed:", retryCause);
          const clipboardMessage =
            retryCause instanceof DOMException &&
            (retryCause.name === "NotAllowedError" ||
              retryCause.name === "SecurityError")
              ? "Trình duyệt không cho ghi clipboard trong phiên thao tác này (có thể do kích hoạt đã hết hạn hoặc quyền chưa được cấp). Hãy thử lại hoặc dùng nút Tải tất cả để tải ZIP."
              : "Sao chép ảnh vào clipboard thất bại. Hãy thử lại hoặc dùng nút Tải tất cả để tải ZIP.";
          const failedSuffix =
            failedNames.length > 0
              ? ` Ảnh lỗi (${failedNames.length}): ${failedNames.join(", ")}.`
              : "";
          setBatchError(
            `${clipboardMessage} Đã render được ${renderedBlobs.length}/${snapshot.length} ảnh nhưng chưa ghi được ảnh nào vào clipboard.${failedSuffix}`,
          );
          return;
        }
      }

      if (!isMountedRef.current) {
        return;
      }

      setBatchStatus(
        `Đã sao chép ${renderedBlobs.length}/${snapshot.length} ảnh PNG có overlay vào clipboard.`,
      );
      if (failedNames.length > 0) {
        setBatchError(
          `Không sao chép được ${failedNames.length} ảnh: ${failedNames.join(", ")}.`,
        );
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (isMountedRef.current) {
        setIsBatchCopying(false);
        setBatchProgress(null);
      }
    }
  }

  const isBusy =
    isExporting || isCopying || isBatchExporting || isBatchCopying;
  const queueBatchDisabled = items.length === 0 || isBusy;
  const queueBatchCopyDisabled = items.length !== 1 || isBusy;
  const visibleQueueSessions = recentQueueSessions.slice(
    0,
    visibleQueueSessionCount,
  );
  const hiddenQueueSessionCount =
    recentQueueSessions.length - visibleQueueSessions.length;

  return (
    <section className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)] lg:items-start">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="rounded-3xl border border-stone-200/80 bg-white p-4 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] sm:p-5"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-6 items-center justify-center rounded-full bg-stone-900 text-[11px] font-semibold text-white">
              1
            </span>
            <h2 className="text-sm font-semibold tracking-tight text-stone-900">
              Xem trước
            </h2>
          </div>
          {photo ? (
            <span className="rounded-full bg-stone-100 px-2.5 py-1 font-mono text-[11px] text-stone-600">
              {photo.width} × {photo.height} px
            </span>
          ) : (
            <span className="text-xs text-stone-400">Chưa có ảnh</span>
          )}
        </div>

        <div className="relative flex min-h-[340px] items-center justify-center overflow-hidden rounded-2xl bg-[radial-gradient(circle_at_50%_35%,#3a3530_0%,#171412_72%)] p-3 sm:min-h-[480px] sm:p-5">
          {!photo && (
            <div className="flex max-w-xs flex-col items-center text-center">
              <div className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-stone-200">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  className="size-7"
                  aria-hidden="true"
                >
                  <rect x="3" y="5" width="18" height="14" rx="2.5" />
                  <circle cx="8.5" cy="10" r="1.5" />
                  <path
                    d="m21 15-4.2-4.2a1.5 1.5 0 0 0-2.1 0L7 18.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <p className="text-sm font-medium text-stone-100">
                Ảnh của bạn sẽ xuất hiện ở đây
              </p>
              <p className="mt-1.5 text-xs leading-5 text-stone-400">
                Kéo-thả ảnh vào đây, dán ảnh bằng Ctrl+V hoặc chọn ảnh ở khung
                bên cạnh để xem thời gian và địa chỉ hiển thị ở góc dưới bên
                phải.
              </p>
            </div>
          )}

          <canvas
            ref={canvasRef}
            aria-label="Ảnh xem trước với lớp thời gian và địa chỉ"
            className={
              photo?.loaded
                ? "block h-auto max-h-[68vh] w-auto max-w-full rounded-lg shadow-2xl shadow-black/40"
                : "hidden"
            }
          />

          {photo && !photo.loaded && (
            <p className="text-sm text-stone-300">Đang tải ảnh…</p>
          )}

          {isDragging && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-stone-950/70 text-sm font-medium text-white">
              Thả ảnh để thêm vào hàng đợi
            </div>
          )}
        </div>

        <p className="mt-3 px-1 text-xs leading-5 text-stone-500">
          {photo ? (
            <>
              <span className="font-medium text-stone-700">{photo.name}</span>
              {" · "}Canvas được vẽ ở kích thước gốc; ảnh chỉ thu nhỏ khi hiển
              thị.
            </>
          ) : (
            "Mọi xử lý diễn ra trong trình duyệt — ảnh không được tải lên máy chủ."
          )}
        </p>

        <div className="mt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500">
              Hàng đợi ({items.length}/{MAX_QUEUE_SIZE})
            </h3>
            {items.length > 0 && (
              <span className="text-[11px] text-stone-400">
                Bấm để chọn · nút × để xóa
              </span>
            )}
          </div>

          <div className="mb-3 grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={handleBatchDownload}
              disabled={queueBatchDisabled}
              aria-label={
                isBatchExporting
                  ? `Đang xuất ${items.length} ảnh trong hàng đợi thành file ZIP`
                  : `Tải tất cả ${items.length} ảnh trong hàng đợi thành file ZIP`
              }
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className="size-3.5"
                aria-hidden="true"
              >
                <path
                  d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {isBatchExporting
                ? "Đang xuất ZIP…"
                : `Tải tất cả (${items.length})`}
            </button>
            <button
              type="button"
              onClick={handleBatchCopy}
              disabled={queueBatchCopyDisabled}
              title={
                items.length > 1
                  ? "Trình duyệt chỉ cho phép sao chép một ảnh vào clipboard mỗi lần. Hãy dùng Tải tất cả (ZIP) để xuất toàn bộ hàng đợi."
                  : undefined
              }
              aria-label={
                isBatchCopying
                  ? `Đang sao chép ${items.length} ảnh trong hàng đợi vào clipboard dạng PNG`
                  : items.length > 1
                    ? "Sao chép tất cả bị vô hiệu hóa khi hàng đợi có hơn 1 ảnh. Trình duyệt chỉ cho phép sao chép một ảnh vào clipboard mỗi lần. Hãy dùng Tải tất cả (ZIP) để xuất toàn bộ hàng đợi."
                    : `Sao chép tất cả ${items.length} ảnh trong hàng đợi vào clipboard dạng PNG`
              }
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className="size-3.5"
                aria-hidden="true"
              >
                <rect x="8" y="8" width="12" height="12" rx="2" />
                <path
                  d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {isBatchCopying
                ? "Đang sao chép…"
                : `Sao chép tất cả (${items.length})`}
            </button>
          </div>

          {batchProgress && (
            <p
              role="status"
              className="mb-2 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs leading-5 text-stone-600"
            >
              {batchProgress.action === "export"
                ? `Đang xuất ${batchProgress.done}/${batchProgress.total} ảnh…`
                : `Đang sao chép ${batchProgress.done}/${batchProgress.total} ảnh…`}
            </p>
          )}

          {batchStatus && (
            <p
              role="status"
              className="mb-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs leading-5 text-emerald-800"
            >
              {batchStatus}
            </p>
          )}

          {batchError && (
            <p
              role="alert"
              className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-5 text-red-700"
            >
              {batchError}
            </p>
          )}

          {items.length > 0 && (
            <ul
              className="grid grid-cols-4 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-5 xl:grid-cols-6"
              aria-label="Hàng đợi ảnh"
            >
              {items.map((item) => {
                const isSelected = item.id === selectedId;

                return (
                  <li key={item.id} className="relative">
                    <button
                      type="button"
                      onClick={() => handleSelect(item.id)}
                      aria-pressed={isSelected}
                      aria-label={`Chọn ảnh ${item.name}`}
                      className={`block w-full overflow-hidden rounded-xl border-2 bg-stone-900 transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 ${
                        isSelected
                          ? "border-stone-900 ring-2 ring-stone-900/20 ring-offset-2"
                          : "border-transparent opacity-75 hover:opacity-100"
                      }`}
                    >
                      {item.loaded && item.url ? (
                        <>
                          {/* eslint-disable-next-line @next/next/no-img-element -- local object URLs are not compatible with next/image optimization */}
                          <img
                            src={item.url}
                            alt=""
                            className="aspect-square w-full object-cover"
                          />
                        </>
                      ) : (
                        <span className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-stone-800 px-1 text-center text-stone-200">
                          <span className="text-base font-semibold leading-none">
                            {(item.name.trim()[0] ?? "?").toUpperCase()}
                          </span>
                          <span className="w-full truncate text-[10px] leading-tight text-stone-400">
                            {item.name}
                          </span>
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemove(item.id)}
                      disabled={isBatchExporting || isBatchCopying}
                      aria-label={`Xóa ảnh ${item.name} khỏi hàng đợi`}
                      title="Xóa ảnh"
                      className="absolute -right-1.5 -top-1.5 inline-flex size-6 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 shadow-sm transition-colors hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-stone-600"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        className="size-3.5"
                        aria-hidden="true"
                      >
                        <path
                          d="M6 6l12 12M18 6 6 18"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-5 border-t border-stone-100 pt-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                Phiên gần đây
              </h3>
              <button
                type="button"
                onClick={() => void handleNewQueueSession()}
                disabled={isBusy}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Phiên mới
              </button>
            </div>

            {storageUnavailable && (
              <p className="mb-2 text-[11px] leading-5 text-stone-500">
                Lưu trữ cục bộ (IndexedDB) không khả dụng — ảnh vẫn dùng được
                trong phiên làm việc này nhưng sẽ không được lưu.
              </p>
            )}

            {queueSessionError && (
              <p
                role="alert"
                className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] leading-5 text-red-700"
              >
                {queueSessionError}
              </p>
            )}

            {recentQueueSessions.length === 0 ? (
              <p className="text-[11px] leading-5 text-stone-400">
                Chưa có phiên hàng đợi nào được lưu.
              </p>
            ) : (
              <>
                <ul className="space-y-2" aria-label="Phiên hàng đợi gần đây">
                  {visibleQueueSessions.map((session) => {
                    const isActiveSession = session.id === activeSessionId;
                    return (
                      <li
                        key={session.id}
                        className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-2.5 py-2"
                      >
                        <input
                          type="text"
                          defaultValue={session.name}
                          aria-label={`Tên phiên ${session.name}`}
                          title="Đổi tên phiên rồi bấm Tab hoặc ra ngoài để lưu"
                          onBlur={(event) =>
                            void handleRenameQueueSession(
                              session.id,
                              event.currentTarget.value,
                            )
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.currentTarget.blur();
                            }
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-xs font-medium text-stone-800 transition-colors focus:border-stone-300 focus:bg-white focus:outline-none"
                        />
                        <span className="text-[11px] text-stone-500">
                          {formatSessionUpdatedAt(session.updatedAt)} ·{" "}
                          {session.imageCount} ảnh
                        </span>
                        {isActiveSession && (
                          <span className="rounded-full bg-stone-900 px-2 py-0.5 text-[10px] font-semibold text-white">
                            Đang mở
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void handleOpenQueueSession(session.id)
                          }
                          disabled={isBusy}
                          aria-label={`Mở phiên ${session.name}`}
                          className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Mở
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleDeleteQueueSession(session.id)
                          }
                          disabled={isBusy}
                          aria-label={`Xóa phiên ${session.name}`}
                          className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 transition-colors hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Xóa
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {hiddenQueueSessionCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleQueueSessionCount(
                        (count) => count + QUEUE_SESSIONS_PAGE_SIZE,
                      )
                    }
                    aria-label={`Xem thêm ${Math.min(QUEUE_SESSIONS_PAGE_SIZE, hiddenQueueSessionCount)} phiên hàng đợi, còn ${hiddenQueueSessionCount} phiên chưa hiển thị`}
                    className="mt-2 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2"
                  >
                    Xem thêm ({hiddenQueueSessionCount} phiên)
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] sm:p-6">
        <div className="mb-5 flex items-center gap-2">
          <span className="inline-flex size-6 items-center justify-center rounded-full bg-stone-900 text-[11px] font-semibold text-white">
            2
          </span>
          <h2 className="text-sm font-semibold tracking-tight text-stone-900">
            Nội dung overlay
          </h2>
        </div>

        <div className="space-y-5">
          <div>
            <label
              htmlFor="photo-upload"
              className="mb-1.5 block text-sm font-medium text-stone-800"
            >
              Ảnh gốc
            </label>
            <input
              id="photo-upload"
              type="file"
              accept="image/*"
              multiple
              onClick={handleFileInputClick}
              onChange={handleFileChange}
              className="block w-full cursor-pointer rounded-xl border border-dashed border-stone-300 bg-stone-50 text-sm text-stone-500 transition-colors file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-stone-900 file:px-3.5 file:py-2.5 file:text-sm file:font-medium file:text-white hover:border-stone-400 hover:file:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2"
            />
            <p className="mt-1.5 text-xs leading-5 text-stone-500">
              Chọn một hoặc nhiều ảnh JPG, PNG hoặc WebP (tối đa{" "}
              {MAX_QUEUE_SIZE} ảnh). Cũng có thể kéo-thả hoặc dán ảnh bằng
              Ctrl+V. Thời gian mặc định lấy theo ngày sửa đổi của tệp.
            </p>
          </div>

          <div>
            <label
              htmlFor="overlay-timestamp"
              className="mb-1.5 block text-sm font-medium text-stone-800"
            >
              Thời gian
            </label>
            <input
              id="overlay-timestamp"
              type="datetime-local"
              step={1}
              value={timestampValue}
              onChange={handleTimestampChange}
              className="block w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10"
            />
            <p className="mt-1.5 text-xs leading-5 text-stone-500">
              {formattedTimestamp ? (
                <>
                  Dòng 1:{" "}
                  <span className="font-medium text-stone-700">
                    {formattedTimestamp}
                  </span>
                </>
              ) : (
                "Để trống nếu không muốn vẽ dòng thời gian."
              )}
            </p>
          </div>

          <div>
            <p
              id="address-heading"
              className="mb-1.5 text-sm font-medium text-stone-800"
            >
              Địa chỉ (dòng 2–4)
            </p>
            <div
              className="space-y-3"
              role="group"
              aria-labelledby="address-heading"
            >
              {addressLines.map((value, index) => (
                <div key={index}>
                  <label
                    htmlFor={`overlay-address-${index}`}
                    className="mb-1 block text-xs font-medium text-stone-500"
                  >
                    Dòng {index + 2}
                  </label>
                  <textarea
                    id={`overlay-address-${index}`}
                    rows={1}
                    value={value}
                    onChange={(event) =>
                      handleAddressChange(index, event.target.value)
                    }
                    placeholder={ADDRESS_PLACEHOLDERS[index]}
                    className="block w-full resize-none rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm leading-5 text-stone-900 transition-colors placeholder:text-stone-400 focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10"
                  />
                </div>
              ))}
            </div>
          </div>

          {addReport && (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm leading-5 text-red-700"
            >
              {addReport}
            </p>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm leading-5 text-red-700"
            >
              {error}
            </p>
          )}

          {copyStatus && (
            <p
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm leading-5 text-emerald-800"
            >
              {copyStatus}
            </p>
          )}

          <div className="space-y-2 border-t border-stone-100 pt-5">
            <div className="grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={handleDownload}
                disabled={!photo || isBusy}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  className="size-4"
                  aria-hidden="true"
                >
                  <path
                    d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {isExporting ? "Đang xuất JPG..." : "Tải ảnh JPG"}
              </button>
              <button
                type="button"
                onClick={handleCopy}
                disabled={!photo || isBusy}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-stone-300 bg-white px-4 py-3 text-sm font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  className="size-4"
                  aria-hidden="true"
                >
                  <rect x="8" y="8" width="12" height="12" rx="2" />
                  <path
                    d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {isCopying ? "Đang sao chép..." : "Sao chép ảnh PNG"}
              </button>
            </div>
            <p className="text-center text-[11px] leading-5 text-stone-400">
              JPEG · chất lượng {Math.round(JPEG_QUALITY * 100)}% · kích thước
              gốc · Copy dạng PNG
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

export type OverlayEditorSection = "overlay" | "batch";

export default function OverlayEditor({
  section = "overlay",
}: {
  section?: OverlayEditorSection;
}) {
  return section === "batch" ? <BatchPanel /> : <QueueOverlayEditor />;
}

function BatchPanel() {
  const [folders, setFolders] = useState<BatchFolder[]>([]);
  const [settings, setSettings] = useState<BatchSettings>(buildInitialBatchSettings);
  const [excelInfo, setExcelInfo] = useState<BatchExcelInfo | null>(null);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [isLoadingExcel, setIsLoadingExcel] = useState(false);
  const [unmatchedSummaries, setUnmatchedSummaries] = useState<
    BatchUnmatchedSummary[]
  >([]);
  const [skippedFileCount, setSkippedFileCount] = useState(0);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [isLoadingImages, setIsLoadingImages] = useState(false);
  const [isExportingBatch, setIsExportingBatch] = useState(false);
  const [exportProgress, setExportProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [exportResult, setExportResult] = useState<BatchExportResult | null>(
    null,
  );
  const [activeBatchSessionId, setActiveBatchSessionId] = useState<
    string | null
  >(null);
  const [recentBatchSessions, setRecentBatchSessions] = useState<
    SessionRecord[]
  >([]);
  const [batchSessionError, setBatchSessionError] = useState<string | null>(
    null,
  );
  const [batchStorageUnavailable, setBatchStorageUnavailable] = useState(false);

  const foldersRef = useRef<BatchFolder[]>([]);
  const settingsRef = useRef<BatchSettings>(settings);
  const excelInfoRef = useRef<BatchExcelInfo | null>(null);
  const excelAssetIdRef = useRef<string | null>(null);
  const activeBatchSessionIdRef = useRef<string | null>(null);
  const batchStorageUnavailableRef = useRef(false);
  const batchAutosaveTimerRef = useRef<number | null>(null);
  const batchPersistPendingRef = useRef(false);
  const batchPersistChainRef = useRef<Promise<void>>(Promise.resolve());
  const addressMapRef = useRef<Map<number, AddressLines> | null>(null);
  const isMountedRef = useRef(false);
  const loadGenerationRef = useRef(0);
  const excelGenerationRef = useRef(0);
  const exportAbortRef = useRef(false);
  const batchFolderInputRef = useRef<HTMLInputElement>(null);
  const batchExcelInputRef = useRef<HTMLInputElement>(null);

  // Batch images keep no object URLs between phases: decode URLs are revoked
  // right after reading dimensions / encoding, and download URLs after a tick.
  // On unmount we bump the generations and abort any in-flight export loop.
  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      loadGenerationRef.current += 1;
      excelGenerationRef.current += 1;
      exportAbortRef.current = true;
      if (batchAutosaveTimerRef.current !== null) {
        window.clearTimeout(batchAutosaveTimerRef.current);
        batchAutosaveTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    listSessions()
      .then((sessions) => {
        if (cancelled || !isMountedRef.current) {
          return;
        }
        setRecentBatchSessions(
          sessions.filter((session) => session.kind === "batch"),
        );
        setBatchSessionError(null);
      })
      .catch((cause: unknown) => {
        if (cancelled || !isMountedRef.current) {
          return;
        }
        if (
          cause instanceof SessionStorageError &&
          cause.kind === "unavailable"
        ) {
          batchStorageUnavailableRef.current = true;
          setBatchStorageUnavailable(true);
        } else {
          setBatchSessionError(
            cause instanceof SessionStorageError
              ? cause.message
              : "Không đọc được danh sách phiên đã lưu.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function commitFolders(next: BatchFolder[]): void {
    foldersRef.current = next;
    setFolders(next);
  }

  function commitSettings(next: BatchSettings): void {
    settingsRef.current = next;
    setSettings(next);
  }

  function commitExcelInfo(next: BatchExcelInfo | null): void {
    excelInfoRef.current = next;
    setExcelInfo(next);
  }

  function setActiveBatchSession(sessionId: string | null): void {
    activeBatchSessionIdRef.current = sessionId;
    setActiveBatchSessionId(sessionId);
  }

  function reportBatchStorageError(cause: unknown): void {
    if (
      cause instanceof SessionStorageError &&
      cause.kind === "unavailable"
    ) {
      batchStorageUnavailableRef.current = true;
      if (isMountedRef.current) {
        setBatchStorageUnavailable(true);
        setBatchSessionError(null);
      }
      return;
    }
    if (!isMountedRef.current) {
      return;
    }
    setBatchSessionError(
      cause instanceof SessionStorageError
        ? cause.message
        : "Không lưu được dữ liệu. Vui lòng thử lại.",
    );
  }

  const refreshBatchSessions = useCallback(async () => {
    try {
      const sessions = await listSessions();
      if (!isMountedRef.current) {
        return;
      }
      setRecentBatchSessions(
        sessions.filter((session) => session.kind === "batch"),
      );
      setBatchSessionError(null);
    } catch (cause) {
      reportBatchStorageError(cause);
    }
  }, []);

  function cancelScheduledBatchPersist(): void {
    if (batchAutosaveTimerRef.current !== null) {
      window.clearTimeout(batchAutosaveTimerRef.current);
      batchAutosaveTimerRef.current = null;
    }
    batchPersistPendingRef.current = false;
  }

  /** Detaches the in-memory batch from its saved session without deleting it. */
  function detachBatchSession(): void {
    cancelScheduledBatchPersist();
    setActiveBatchSession(null);
  }

  /**
   * Persists the current in-memory batch snapshot: saves each original image
   * Blob once (assigning assetIds), then folder/edit records and the session
   * summary/settings/Excel info. Serialized through a promise chain so a
   * debounced save never overlaps an import-time save.
   */
  function persistBatchSnapshot(): Promise<void> {
    batchPersistPendingRef.current = false;
    const run = async (): Promise<void> => {
      if (!isMountedRef.current || batchStorageUnavailableRef.current) {
        return;
      }
      const snapshotFolders = foldersRef.current;
      const snapshotSettings = settingsRef.current;
      const snapshotExcelInfo = excelInfoRef.current;
      const totalImages = snapshotFolders.reduce(
        (sum, folder) => sum + folder.images.length,
        0,
      );
      if (
        !activeBatchSessionIdRef.current &&
        snapshotFolders.length === 0 &&
        snapshotExcelInfo === null
      ) {
        return;
      }

      try {
        if (!activeBatchSessionIdRef.current) {
          const session = await createSession({
            kind: "batch",
            name: buildBatchSessionName(new Date()),
            settings: serializeBatchSettings(snapshotSettings),
            excelInfo: snapshotExcelInfo
              ? serializeBatchExcelInfo(snapshotExcelInfo)
              : null,
            excelAssetId: excelAssetIdRef.current,
          });
          setActiveBatchSession(session.id);
        }
        const sessionId = activeBatchSessionIdRef.current;
        if (!sessionId) {
          return;
        }

        let assignedAny = false;
        for (const folder of snapshotFolders) {
          for (const image of folder.images) {
            if (image.assetId || batchStorageUnavailableRef.current) {
              continue;
            }
            const assetId = newSessionId();
            await saveAsset({
              assetId,
              blob: image.file,
              mimeType: image.file.type || "application/octet-stream",
              fileName: image.name,
              size: image.file.size,
              width: image.width ?? 0,
              height: image.height ?? 0,
              kind: "image",
              createdAt: new Date().toISOString(),
            });
            image.assetId = assetId;
            assignedAny = true;
          }
        }
        if (assignedAny && isMountedRef.current) {
          commitFolders(
            snapshotFolders.map((folder) => ({
              ...folder,
              images: folder.images.map((image) => ({ ...image })),
            })),
          );
        }

        for (const folder of snapshotFolders) {
          await upsertFolder({
            sessionId,
            folderNumber: folder.folderNumber,
            label: folder.label,
            addressLines: [
              folder.addressLines[0],
              folder.addressLines[1],
              folder.addressLines[2],
            ],
            missingAddress: folder.missingAddress,
          });
          for (let index = 0; index < folder.images.length; index += 1) {
            const image = folder.images[index];
            if (!image.assetId) {
              continue;
            }
            await upsertEdit({
              sessionId,
              assetId: image.assetId,
              order: index,
              folderNumber: folder.folderNumber,
              timestampValue: image.timestampValue,
              addressLines: ["", "", ""],
            });
          }
        }

        await updateSession(sessionId, {
          settings: serializeBatchSettings(snapshotSettings),
          excelInfo: snapshotExcelInfo
            ? serializeBatchExcelInfo(snapshotExcelInfo)
            : null,
          excelAssetId: excelAssetIdRef.current,
          imageCount: totalImages,
        });
        if (isMountedRef.current) {
          setBatchSessionError(null);
        }
        await refreshBatchSessions();
      } catch (cause) {
        console.error("Persisting batch session failed:", cause);
        reportBatchStorageError(cause);
      }
    };

    const chained = batchPersistChainRef.current.then(run, run);
    batchPersistChainRef.current = chained;
    return chained;
  }

  function scheduleBatchPersist(): void {
    if (batchStorageUnavailableRef.current) {
      return;
    }
    batchPersistPendingRef.current = true;
    if (batchAutosaveTimerRef.current !== null) {
      window.clearTimeout(batchAutosaveTimerRef.current);
    }
    batchAutosaveTimerRef.current = window.setTimeout(() => {
      batchAutosaveTimerRef.current = null;
      void persistBatchSnapshot();
    }, 400);
  }

  async function flushBatchPersist(): Promise<void> {
    if (batchAutosaveTimerRef.current !== null) {
      window.clearTimeout(batchAutosaveTimerRef.current);
      batchAutosaveTimerRef.current = null;
    }
    if (batchPersistPendingRef.current) {
      await persistBatchSnapshot();
    }
  }

  /**
   * Importing a new folder tree replaces the in-memory batch, so it also
   * replaces the saved session: a fresh session is created (keeping the
   * Excel asset/info) and the old one deleted, which also cleans up its
   * now-unreferenced image assets.
   */
  async function recycleBatchSessionForNewFolders(): Promise<void> {
    const oldSessionId = activeBatchSessionIdRef.current;
    if (!oldSessionId || batchStorageUnavailableRef.current) {
      return;
    }
    cancelScheduledBatchPersist();
    try {
      const session = await createSession({
        kind: "batch",
        name: buildBatchSessionName(new Date()),
        settings: serializeBatchSettings(settingsRef.current),
        excelInfo: excelInfoRef.current
          ? serializeBatchExcelInfo(excelInfoRef.current)
          : null,
        excelAssetId: excelAssetIdRef.current,
      });
      setActiveBatchSession(session.id);
      await deleteSession(oldSessionId);
    } catch (cause) {
      console.error("Recycling batch session failed:", cause);
      reportBatchStorageError(cause);
    }
  }

  async function handleBatchFolderChange(
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) {
      return;
    }

    const generation = loadGenerationRef.current + 1;
    loadGenerationRef.current = generation;
    setBatchError(null);
    setScheduleError(null);
    setExportResult(null);

    const grouping = groupBatchFiles(files);
    setUnmatchedSummaries(
      grouping.unmatched.map((group) => ({
        label: group.label,
        imageCount: group.images.length,
      })),
    );
    setSkippedFileCount(grouping.skippedFiles.length);

    const matchedImageCount = grouping.folders.reduce(
      (sum, folder) => sum + folder.images.length,
      0,
    );

    if (grouping.totalImages === 0) {
      commitFolders([]);
      detachBatchSession();
      setIsLoadingImages(false);
      setBatchError("Không tìm thấy ảnh hợp lệ trong cây folder đã chọn.");
      return;
    }

    if (grouping.totalImages > MAX_BATCH_IMAGES) {
      commitFolders([]);
      detachBatchSession();
      setIsLoadingImages(false);
      setBatchError(
        `Cây folder có ${grouping.totalImages} ảnh, vượt giới hạn ${MAX_BATCH_IMAGES} ảnh mỗi batch. Hãy chia nhỏ rồi thử lại.`,
      );
      return;
    }

    if (matchedImageCount === 0) {
      commitFolders([]);
      detachBatchSession();
      setIsLoadingImages(false);
      setBatchError(
        "Không có folder nào bắt đầu bằng số thứ tự (ví dụ: 1, 2, 3…). Hãy chọn đúng cây folder đánh số.",
      );
      return;
    }

    // Prefill today's date at 08:45 on first use (client event handler only).
    let scheduleSettings = settingsRef.current;
    if (scheduleSettings.startValue.trim() === "") {
      scheduleSettings = {
        ...scheduleSettings,
        startValue: defaultBatchStartValue(),
      };
      commitSettings(scheduleSettings);
    }

    setIsLoadingImages(true);

    try {
      const allImages = grouping.folders.flatMap((folder) => folder.images);
      // Decode in parallel (bounded) only to validate files and read sizes;
      // image elements and object URLs are released immediately so a large
      // batch never keeps decoded images in memory.
      const decoded = await decodeWithConcurrency(
        allImages,
        6,
        async (image) => {
          const result = await decodeImageFile(image.file);
          if (!result) {
            return null;
          }
          const dimensions = {
            width: result.image.naturalWidth,
            height: result.image.naturalHeight,
          };
          URL.revokeObjectURL(result.url);
          return dimensions;
        },
      );

      if (!isMountedRef.current || generation !== loadGenerationRef.current) {
        return;
      }

      let cursor = 0;
      let imageSequence = 0;
      const nextFolders: BatchFolder[] = grouping.folders.map((group) => {
        const archiveNames = dedupeArchiveNames(
          group.images.map((image) => image.name),
        );
        const mappedLines = addressMapRef.current?.get(group.folderNumber);

        const images: BatchImage[] = group.images.map((image, index) => {
          const dimensions = decoded[cursor];
          cursor += 1;
          imageSequence += 1;

          return {
            id: `batch-image-${imageSequence}`,
            name: image.name,
            archiveName: archiveNames[index] ?? image.name,
            file: image.file,
            assetId: null,
            width: dimensions ? dimensions.width : null,
            height: dimensions ? dimensions.height : null,
            decodeError: dimensions
              ? null
              : "Không đọc được ảnh (tệp hỏng hoặc định dạng không được trình duyệt hỗ trợ).",
            timestampValue: "",
          };
        });

        return {
          folderNumber: group.folderNumber,
          label: group.label,
          addressLines: mappedLines
            ? ([mappedLines[0], mappedLines[1], mappedLines[2]] as AddressLines)
            : (["", "", ""] as AddressLines),
          missingAddress: mappedLines === undefined,
          images,
        };
      });

      const scheduled = applyScheduleToFolders(
        nextFolders,
        scheduleSettings,
      );
      commitFolders(scheduled.folders);
      setScheduleError(scheduled.error);
      await recycleBatchSessionForNewFolders();
      if (isMountedRef.current && generation === loadGenerationRef.current) {
        await persistBatchSnapshot();
      }
    } catch (cause) {
      console.error("Batch folder load failed:", cause);
      if (isMountedRef.current && generation === loadGenerationRef.current) {
        setBatchError("Không thể đọc cây folder ảnh. Hãy thử lại.");
      }
    } finally {
      if (isMountedRef.current && generation === loadGenerationRef.current) {
        setIsLoadingImages(false);
      }
    }
  }

  async function handleBatchExcelChange(
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    const generation = excelGenerationRef.current + 1;
    excelGenerationRef.current = generation;
    setExcelError(null);
    setIsLoadingExcel(true);
    setExportResult(null);

    try {
      const buffer = await file.arrayBuffer();
      const sheets = await readXlsxSheets(buffer);

      if (!isMountedRef.current || generation !== excelGenerationRef.current) {
        return;
      }

      let selected: {
        sheetName: string;
        mapping: AddressMappingResult;
      } | null = null;

      for (const sheet of sheets) {
        const mapping = extractAddressMapping(sheet.rows);
        if (mapping.headerRowIndex !== null) {
          selected = { sheetName: sheet.name, mapping };
          break;
        }
      }

      if (!selected) {
        setExcelError(
          "Không tìm thấy dòng tiêu đề chứa cả cột STT và cột Địa chỉ trong file Excel (đã thử tất cả sheet).",
        );
        return;
      }

      addressMapRef.current = selected.mapping.map;
      commitExcelInfo({
        fileName: file.name,
        sheetName: selected.sheetName,
        headerRowNumber:
          selected.mapping.headerRowIndex === null
            ? 0
            : selected.mapping.headerRowIndex + 1,
        rowCount: selected.mapping.map.size,
        duplicateStt: selected.mapping.duplicates,
      });
      commitFolders(
        replaceBatchAddresses(foldersRef.current, selected.mapping.map),
      );

      if (!batchStorageUnavailableRef.current) {
        const excelAssetId = newSessionId();
        try {
          await saveAsset({
            assetId: excelAssetId,
            blob: file,
            mimeType:
              file.type ||
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            fileName: file.name,
            size: file.size,
            width: 0,
            height: 0,
            kind: "excel",
            createdAt: new Date().toISOString(),
          });
          excelAssetIdRef.current = excelAssetId;
        } catch (cause) {
          console.error("Persisting batch Excel file failed:", cause);
          reportBatchStorageError(cause);
        }
        if (isMountedRef.current && generation === excelGenerationRef.current) {
          await persistBatchSnapshot();
        }
      }
    } catch (cause) {
      console.error("Excel read failed:", cause);
      if (isMountedRef.current && generation === excelGenerationRef.current) {
        setExcelError(
          "Không đọc được file Excel .xlsx. Hãy kiểm tra file và thử lại.",
        );
      }
    } finally {
      if (isMountedRef.current && generation === excelGenerationRef.current) {
        setIsLoadingExcel(false);
      }
    }
  }

  function handleBatchSettingsChange(patch: Partial<BatchSettings>): void {
    const nextSettings = { ...settingsRef.current, ...patch };
    commitSettings(nextSettings);
    setExportResult(null);

    const scheduled = applyScheduleToFolders(foldersRef.current, nextSettings);
    commitFolders(scheduled.folders);
    setScheduleError(scheduled.error);
    scheduleBatchPersist();
  }

  function handleBatchAddressChange(
    folderNumber: number,
    lineIndex: number,
    value: string,
  ): void {
    setExportResult(null);
    commitFolders(
      foldersRef.current.map((folder) =>
        folder.folderNumber === folderNumber
          ? {
              ...folder,
              addressLines: replaceAddressLine(
                folder.addressLines,
                lineIndex,
                value,
              ),
            }
          : folder,
      ),
    );
    scheduleBatchPersist();
  }

  function handleBatchTimestampChange(
    folderNumber: number,
    imageId: string,
    value: string,
  ): void {
    setExportResult(null);
    commitFolders(
      foldersRef.current.map((folder) =>
        folder.folderNumber === folderNumber
          ? {
              ...folder,
              images: folder.images.map((image) =>
                image.id === imageId
                  ? { ...image, timestampValue: value }
                  : image,
              ),
            }
          : folder,
      ),
    );
    scheduleBatchPersist();
  }

  function handleBatchClear(): void {
    if (isExportingBatch) {
      return;
    }

    loadGenerationRef.current += 1;
    excelGenerationRef.current += 1;
    addressMapRef.current = null;
    excelAssetIdRef.current = null;

    // Clearing the in-memory batch detaches it from the saved session; the
    // saved session itself stays in Recent Sessions until deleted there.
    cancelScheduledBatchPersist();
    setActiveBatchSession(null);

    commitFolders([]);
    setUnmatchedSummaries([]);
    setSkippedFileCount(0);
    commitExcelInfo(null);
    setExcelError(null);
    setBatchError(null);
    setScheduleError(null);
    setExportResult(null);
    setExportProgress(null);
    setIsLoadingImages(false);
    setIsLoadingExcel(false);

    if (batchFolderInputRef.current) {
      batchFolderInputRef.current.value = "";
    }
    if (batchExcelInputRef.current) {
      batchExcelInputRef.current.value = "";
    }
  }

  async function handleNewBatchSession(): Promise<void> {
    if (isExportingBatch || isLoadingImages || isLoadingExcel) {
      return;
    }
    await flushBatchPersist();
    handleBatchClear();
  }

  async function handleOpenBatchSession(sessionId: string): Promise<void> {
    if (isExportingBatch || isLoadingImages || isLoadingExcel) {
      return;
    }
    await flushBatchPersist();

    loadGenerationRef.current += 1;
    excelGenerationRef.current += 1;

    try {
      const session = await getSession(sessionId);
      if (!session) {
        setBatchSessionError("Phiên đã lưu không còn tồn tại.");
        await refreshBatchSessions();
        return;
      }
      const folderRecords = await listFolders(sessionId);
      const editRecords = await listEdits(sessionId);

      // Rebuild folders/images from metadata only; original Blobs are wrapped
      // in File objects without decoding (export still decodes sequentially).
      let imageSequence = 0;
      const restoredFolders: BatchFolder[] = [];
      for (const folderRecord of folderRecords) {
        const folderEdits = editRecords
          .filter((edit) => edit.folderNumber === folderRecord.folderNumber)
          .sort((a, b) => a.order - b.order);
        const images: BatchImage[] = [];
        for (const edit of folderEdits) {
          const asset = await getAsset(edit.assetId);
          const name = asset?.fileName ?? "Ảnh đã lưu";
          const width = asset?.width ?? 0;
          const height = asset?.height ?? 0;
          const file = asset
            ? new File([asset.blob], name, {
                type: asset.mimeType || asset.blob.type || "image/jpeg",
              })
            : new File([], name, { type: "image/jpeg" });
          imageSequence += 1;
          images.push({
            id: `batch-image-${imageSequence}`,
            name,
            archiveName: name,
            file,
            assetId: edit.assetId,
            width: width > 0 ? width : null,
            height: height > 0 ? height : null,
            decodeError:
              asset && width > 0 && height > 0
                ? null
                : "Không đọc được ảnh (tệp hỏng hoặc định dạng không được trình duyệt hỗ trợ).",
            timestampValue: edit.timestampValue,
          });
        }
        const archiveNames = dedupeArchiveNames(images.map((i) => i.name));
        images.forEach((image, index) => {
          image.archiveName = archiveNames[index] ?? image.name;
        });
        restoredFolders.push({
          folderNumber: folderRecord.folderNumber,
          label: folderRecord.label,
          addressLines: [
            folderRecord.addressLines[0],
            folderRecord.addressLines[1],
            folderRecord.addressLines[2],
          ],
          missingAddress: folderRecord.missingAddress,
          images,
        });
      }

      commitFolders(restoredFolders);
      commitSettings(parseStoredBatchSettings(session.settings));
      const restoredExcelInfo = parseStoredBatchExcelInfo(session.excelInfo);
      commitExcelInfo(restoredExcelInfo);
      excelAssetIdRef.current = session.excelAssetId ?? null;

      // Rebuilding the address map needs the original Excel rows (a later
      // folder import or re-import relies on them); read back only the saved
      // Excel Blob for this session. Folder addresses already came from the
      // folder records, so a failure here only affects future imports.
      addressMapRef.current = new Map(
        restoredFolders.map((folder) => [
          folder.folderNumber,
          [...folder.addressLines] as AddressLines,
        ]),
      );
      if (session.excelAssetId) {
        try {
          const excelAsset = await getAsset(session.excelAssetId);
          if (excelAsset) {
            const buffer = await excelAsset.blob.arrayBuffer();
            const sheets = await readXlsxSheets(buffer);
            for (const sheet of sheets) {
              const mapping = extractAddressMapping(sheet.rows);
              if (mapping.headerRowIndex !== null) {
                addressMapRef.current = mapping.map;
                break;
              }
            }
          }
        } catch (cause) {
          console.error("Rebuilding batch address map failed:", cause);
        }
      }

      setActiveBatchSession(sessionId);
      setUnmatchedSummaries([]);
      setSkippedFileCount(0);
      setExcelError(null);
      setBatchError(null);
      setScheduleError(null);
      setExportResult(null);
      setExportProgress(null);
      setBatchSessionError(null);
    } catch (cause) {
      console.error("Opening batch session failed:", cause);
      reportBatchStorageError(cause);
    }
  }

  async function handleDeleteBatchSession(sessionId: string): Promise<void> {
    if (isExportingBatch || isLoadingImages || isLoadingExcel) {
      return;
    }
    const isActive = activeBatchSessionIdRef.current === sessionId;
    if (isActive) {
      cancelScheduledBatchPersist();
    } else {
      await flushBatchPersist();
    }
    try {
      await deleteSession(sessionId);
      if (isActive && isMountedRef.current) {
        handleBatchClear();
      }
      setBatchSessionError(null);
      await refreshBatchSessions();
    } catch (cause) {
      console.error("Deleting batch session failed:", cause);
      reportBatchStorageError(cause);
    }
  }

  async function handleRenameBatchSession(
    sessionId: string,
    rawName: string,
  ): Promise<void> {
    const name = rawName.trim();
    const current = recentBatchSessions.find((s) => s.id === sessionId);
    if (!name || !current || name === current.name) {
      return;
    }
    try {
      await updateSession(sessionId, { name });
      setBatchSessionError(null);
      await refreshBatchSessions();
    } catch (cause) {
      console.error("Renaming batch session failed:", cause);
      reportBatchStorageError(cause);
    }
  }

  async function handleBatchExport(): Promise<void> {
    if (isExportingBatch || isLoadingImages || isLoadingExcel) {
      return;
    }

    const currentFolders = foldersRef.current;
    const tasks = currentFolders.flatMap((folder) =>
      folder.images
        .filter((image) => image.decodeError === null)
        .map((image) => ({ folder, image })),
    );
    if (tasks.length === 0) {
      return;
    }

    const totalImages = currentFolders.reduce(
      (sum, folder) => sum + folder.images.length,
      0,
    );
    const errors: BatchExportError[] = currentFolders.flatMap((folder) =>
      folder.images
        .filter((image) => image.decodeError !== null)
        .map((image) => ({
          folderNumber: folder.folderNumber,
          imageName: image.name,
          reason: image.decodeError ?? "Không đọc được ảnh.",
        })),
    );

    exportAbortRef.current = false;
    setIsExportingBatch(true);
    setBatchError(null);
    setExportResult(null);
    setExportProgress({ done: 0, total: tasks.length });

    // One offscreen canvas reused for every image; the preview canvas is not touched.
    const canvas = document.createElement("canvas");
    let exportedCount = 0;

    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();

      for (let index = 0; index < tasks.length; index += 1) {
        if (exportAbortRef.current) {
          break;
        }

        const { folder, image } = tasks[index];
        let objectUrl: string | null = null;

        try {
          const decoded = await decodeImageFile(image.file);
          if (!decoded) {
            throw new Error("Không đọc được ảnh khi xuất.");
          }
          objectUrl = decoded.url;

          let timestamp: Date | null = null;
          if (image.timestampValue.trim() !== "") {
            const parsed = parseVietnamDateTimeLocal(image.timestampValue);
            if (!parsed) {
              throw new Error("Thời gian không hợp lệ.");
            }
            // formatTimestamp() reads host-local parts; adapt the instant so the
            // rendered overlay text always shows the scheduled Vietnam time.
            timestamp = toVietnamWallClockLocalDate(parsed);
          }

          renderPhotoOverlay(
            canvas,
            decoded.image,
            timestamp,
            folder.addressLines,
          );
          const blob = await canvasToJpegBlob(canvas);
          zip.file(`${folder.folderNumber}/${image.archiveName}`, blob);
          exportedCount += 1;
        } catch (cause) {
          console.error("Batch image export failed:", cause);
          errors.push({
            folderNumber: folder.folderNumber,
            imageName: image.name,
            reason: describeBatchExportError(cause),
          });
        } finally {
          if (objectUrl !== null) {
            URL.revokeObjectURL(objectUrl);
          }
        }

        if (isMountedRef.current && !exportAbortRef.current) {
          setExportProgress({ done: index + 1, total: tasks.length });
        }
        // Yield between images so the progress indicator can repaint.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 0);
        });
      }

      if (exportAbortRef.current) {
        return;
      }

      let archiveFileName: string | null = null;
      if (exportedCount > 0) {
        const zipBlob = await zip.generateAsync({ type: "blob" });
        if (exportAbortRef.current) {
          return;
        }

        archiveFileName = "batch-overlay.zip";
        const downloadUrl = URL.createObjectURL(zipBlob);
        const anchor = document.createElement("a");
        anchor.href = downloadUrl;
        anchor.download = archiveFileName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      }

      if (isMountedRef.current && !exportAbortRef.current) {
        setExportResult({
          totalImages,
          exportedCount,
          errors,
          missingAddressFolders: currentFolders
            .filter((folder) => folder.missingAddress)
            .map((folder) => ({
              folderNumber: folder.folderNumber,
              hasManualAddress: folder.addressLines.some(
                (line) => line.trim() !== "",
              ),
            })),
          unmatchedGroups: unmatchedSummaries,
          archiveFileName,
        });
      }
    } catch (cause) {
      console.error("Batch ZIP export failed:", cause);
      if (isMountedRef.current) {
        setBatchError("Xuất ZIP thất bại. Hãy thử lại.");
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (isMountedRef.current) {
        setIsExportingBatch(false);
        setExportProgress(null);
      }
    }
  }

  const batchBusy = isExportingBatch || isLoadingImages || isLoadingExcel;
  const totalImageCount = folders.reduce(
    (sum, folder) => sum + folder.images.length,
    0,
  );
  const exportableCount = folders.reduce(
    (sum, folder) =>
      sum +
      folder.images.filter((image) => image.decodeError === null).length,
    0,
  );
  const canExportBatch = exportableCount > 0 && !batchBusy;

  return (
    <section
      aria-labelledby="batch-heading"
      className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] sm:p-6"
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="inline-flex size-6 items-center justify-center rounded-full bg-stone-900 text-[11px] font-semibold text-white">
          3
        </span>
        <h2
          id="batch-heading"
          className="text-sm font-semibold tracking-tight text-stone-900"
        >
          Batch theo folder đánh số
        </h2>
        <span className="ml-auto text-xs text-stone-400">
          Xuất ZIP · xử lý tuần tự trong trình duyệt
        </span>
      </div>
      <p className="mb-5 max-w-3xl text-xs leading-5 text-stone-500">
        Chọn cây folder ảnh có tên folder bắt đầu bằng số thứ tự và file Excel
        địa chỉ. Ứng dụng ghép địa chỉ theo STT, sinh thời gian theo khung giờ
        Việt Nam (bỏ Chủ nhật) với khoảng cách ngẫu nhiên có hạt giống cố định
        để bạn đối chiếu, sửa trực tiếp rồi mới xuất ZIP.
      </p>

      <div className="mb-5 border-b border-stone-100 pb-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Phiên batch gần đây
          </h3>
          <button
            type="button"
            onClick={() => void handleNewBatchSession()}
            disabled={batchBusy}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Phiên mới
          </button>
        </div>

        {batchStorageUnavailable && (
          <p className="mb-2 text-[11px] leading-5 text-stone-500">
            Lưu trữ cục bộ (IndexedDB) không khả dụng — batch vẫn dùng được
            trong phiên làm việc này nhưng sẽ không được lưu.
          </p>
        )}

        {batchSessionError && (
          <p
            role="alert"
            className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] leading-5 text-red-700"
          >
            {batchSessionError}
          </p>
        )}

        {recentBatchSessions.length === 0 ? (
          <p className="text-[11px] leading-5 text-stone-400">
            Chưa có phiên batch nào được lưu.
          </p>
        ) : (
          <ul className="space-y-2" aria-label="Phiên batch gần đây">
            {recentBatchSessions.map((session) => {
              const isActiveSession = session.id === activeBatchSessionId;
              return (
                <li
                  key={session.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-2.5 py-2"
                >
                  <input
                    type="text"
                    defaultValue={session.name}
                    aria-label={`Tên phiên ${session.name}`}
                    title="Đổi tên phiên rồi bấm Tab hoặc ra ngoài để lưu"
                    onBlur={(event) =>
                      void handleRenameBatchSession(
                        session.id,
                        event.currentTarget.value,
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.currentTarget.blur();
                      }
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-xs font-medium text-stone-800 transition-colors focus:border-stone-300 focus:bg-white focus:outline-none"
                  />
                  <span className="text-[11px] text-stone-500">
                    {formatSessionUpdatedAt(session.updatedAt)} ·{" "}
                    {session.imageCount} ảnh
                  </span>
                  {isActiveSession && (
                    <span className="rounded-full bg-stone-900 px-2 py-0.5 text-[10px] font-semibold text-white">
                      Đang mở
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleOpenBatchSession(session.id)}
                    disabled={batchBusy}
                    aria-label={`Mở phiên ${session.name}`}
                    className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Mở
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteBatchSession(session.id)}
                    disabled={batchBusy}
                    aria-label={`Xóa phiên ${session.name}`}
                    className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 transition-colors hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Xóa
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="batch-folder-input"
              className="mb-1.5 block text-sm font-medium text-stone-800"
            >
              Cây folder ảnh (đánh số 1, 2, 3…)
            </label>
            <input
              ref={batchFolderInputRef}
              id="batch-folder-input"
              type="file"
              multiple
              {...BATCH_DIRECTORY_INPUT_PROPS}
              disabled={batchBusy}
              onClick={clearInputValueOnClick}
              onChange={handleBatchFolderChange}
              className="block w-full cursor-pointer rounded-xl border border-dashed border-stone-300 bg-stone-50 text-sm text-stone-500 transition-colors file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-stone-900 file:px-3.5 file:py-2.5 file:text-sm file:font-medium file:text-white hover:border-stone-400 hover:file:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <p className="mt-1.5 text-xs leading-5 text-stone-500">
              Chọn thư mục gốc chứa các folder con như “1 - …”, “2 - …”. Ảnh
              trong mỗi folder xếp theo tên tự nhiên. Tối đa {MAX_BATCH_IMAGES}{" "}
              ảnh mỗi batch.
            </p>
          </div>

          <div>
            <label
              htmlFor="batch-excel-input"
              className="mb-1.5 block text-sm font-medium text-stone-800"
            >
              File địa chỉ Excel (.xlsx)
            </label>
            <input
              ref={batchExcelInputRef}
              id="batch-excel-input"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={batchBusy}
              onClick={clearInputValueOnClick}
              onChange={handleBatchExcelChange}
              className="block w-full cursor-pointer rounded-xl border border-dashed border-stone-300 bg-stone-50 text-sm text-stone-500 transition-colors file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-stone-900 file:px-3.5 file:py-2.5 file:text-sm file:font-medium file:text-white hover:border-stone-400 hover:file:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <p className="mt-1.5 text-xs leading-5 text-stone-500">
              Đọc trực tiếp trong trình duyệt. Tự tìm dòng tiêu đề có cột STT và
              cột Địa chỉ (không cần ở dòng 1); mỗi STT là số folder.
            </p>
          </div>
        </div>

        <div className="grid gap-3 rounded-2xl border border-stone-200 bg-stone-50/70 p-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            Thiết lập thời gian (giờ Việt Nam)
          </h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="batch-start"
                className="mb-1 block text-xs font-medium text-stone-600"
              >
                Bắt đầu folder đầu tiên
              </label>
              <input
                id="batch-start"
                type="datetime-local"
                step={1}
                value={settings.startValue}
                disabled={batchBusy}
                onChange={(event) =>
                  handleBatchSettingsChange({ startValue: event.target.value })
                }
                className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
              />
            </div>
            <div>
              <span className="mb-1 block text-xs font-medium text-stone-600">
                Trong cùng folder — khoảng cách ngẫu nhiên (giây)
              </span>
              <div className="flex items-center gap-2">
                <label htmlFor="batch-intra-min" className="sr-only">
                  Trong folder tối thiểu (giây)
                </label>
                <input
                  id="batch-intra-min"
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Trong folder tối thiểu (giây)"
                  placeholder="Tối thiểu"
                  value={settings.intraMinSeconds}
                  disabled={batchBusy}
                  onChange={(event) =>
                    handleBatchSettingsChange({
                      intraMinSeconds: event.target.value,
                    })
                  }
                  className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
                />
                <span className="text-xs text-stone-400">–</span>
                <label htmlFor="batch-intra-max" className="sr-only">
                  Trong folder tối đa (giây)
                </label>
                <input
                  id="batch-intra-max"
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Trong folder tối đa (giây)"
                  placeholder="Tối đa"
                  value={settings.intraMaxSeconds}
                  disabled={batchBusy}
                  onChange={(event) =>
                    handleBatchSettingsChange({
                      intraMaxSeconds: event.target.value,
                    })
                  }
                  className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
                />
              </div>
              <p className="mt-1 text-[11px] text-stone-400">
                Mặc định 60–120 giây (1–2 phút)
              </p>
            </div>
            <div>
              <span className="mb-1 block text-xs font-medium text-stone-600">
                Giữa các folder — khoảng cách ngẫu nhiên (giây)
              </span>
              <div className="flex items-center gap-2">
                <label htmlFor="batch-inter-min" className="sr-only">
                  Giữa folder tối thiểu (giây)
                </label>
                <input
                  id="batch-inter-min"
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Giữa folder tối thiểu (giây)"
                  placeholder="Tối thiểu"
                  value={settings.interMinSeconds}
                  disabled={batchBusy}
                  onChange={(event) =>
                    handleBatchSettingsChange({
                      interMinSeconds: event.target.value,
                    })
                  }
                  className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
                />
                <span className="text-xs text-stone-400">–</span>
                <label htmlFor="batch-inter-max" className="sr-only">
                  Giữa folder tối đa (giây)
                </label>
                <input
                  id="batch-inter-max"
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Giữa folder tối đa (giây)"
                  placeholder="Tối đa"
                  value={settings.interMaxSeconds}
                  disabled={batchBusy}
                  onChange={(event) =>
                    handleBatchSettingsChange({
                      interMaxSeconds: event.target.value,
                    })
                  }
                  className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
                />
              </div>
              <p className="mt-1 text-[11px] text-stone-400">
                Mặc định 1200–1800 giây (20–30 phút)
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label
                htmlFor="batch-morning-start"
                className="mb-1 block text-xs font-medium text-stone-600"
              >
                Sáng bắt đầu
              </label>
              <input
                id="batch-morning-start"
                type="time"
                value={settings.morningStart}
                disabled={batchBusy}
                onChange={(event) =>
                  handleBatchSettingsChange({
                    morningStart: event.target.value,
                  })
                }
                className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
              />
            </div>
            <div>
              <label
                htmlFor="batch-morning-end"
                className="mb-1 block text-xs font-medium text-stone-600"
              >
                Sáng kết thúc
              </label>
              <input
                id="batch-morning-end"
                type="time"
                value={settings.morningEnd}
                disabled={batchBusy}
                onChange={(event) =>
                  handleBatchSettingsChange({ morningEnd: event.target.value })
                }
                className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
              />
            </div>
            <div>
              <label
                htmlFor="batch-afternoon-start"
                className="mb-1 block text-xs font-medium text-stone-600"
              >
                Chiều bắt đầu
              </label>
              <input
                id="batch-afternoon-start"
                type="time"
                value={settings.afternoonStart}
                disabled={batchBusy}
                onChange={(event) =>
                  handleBatchSettingsChange({
                    afternoonStart: event.target.value,
                  })
                }
                className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
              />
            </div>
            <div>
              <label
                htmlFor="batch-afternoon-end"
                className="mb-1 block text-xs font-medium text-stone-600"
              >
                Chiều kết thúc
              </label>
              <input
                id="batch-afternoon-end"
                type="time"
                value={settings.afternoonEnd}
                disabled={batchBusy}
                onChange={(event) =>
                  handleBatchSettingsChange({
                    afternoonEnd: event.target.value,
                  })
                }
                className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
              />
            </div>
          </div>
          <p className="text-[11px] leading-5 text-stone-500">
            Khung giờ mặc định 08:45–11:30 và 14:00–16:30; Chủ nhật được bỏ
            qua, thứ Bảy vẫn làm việc. Khoảng cách giữa các ảnh được rút ngẫu
            nhiên theo hạt giống cố định (cùng dữ liệu luôn ra cùng kết quả);
            phút/giây của mốc không bị cấm giá trị nào. Mốc rơi ngoài khung giờ
            được dời tới đầu khung hợp lệ kế tiếp (khoảng cách qua biên có thể
            vượt dải). Đổi thiết lập sẽ sinh lại toàn bộ thời gian (mất chỉnh
            sửa thời gian thủ công).
          </p>
        </div>

        {isLoadingImages && (
          <p
            role="status"
            className="rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs leading-5 text-stone-600"
          >
            Đang đọc và kiểm tra ảnh trong cây folder…
          </p>
        )}

        {isLoadingExcel && (
          <p
            role="status"
            className="rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs leading-5 text-stone-600"
          >
            Đang đọc file Excel…
          </p>
        )}

        {excelInfo && (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs leading-5 text-emerald-800">
            Đã đọc{" "}
            <span className="font-medium">{excelInfo.fileName}</span> — sheet{" "}
            <span className="font-medium">{excelInfo.sheetName}</span>, dòng
            tiêu đề {excelInfo.headerRowNumber}, {excelInfo.rowCount} mã STT.
            {excelInfo.duplicateStt.length > 0 &&
              ` STT trùng (giữ dòng đầu tiên): ${excelInfo.duplicateStt.join(", ")}.`}
          </p>
        )}

        {unmatchedSummaries.length > 0 && (
          <p
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-5 text-amber-800"
          >
            Bỏ qua {unmatchedSummaries.length} nhóm không bắt đầu bằng số
            folder:{" "}
            {unmatchedSummaries
              .map((group) => `${group.label} (${group.imageCount} ảnh)`)
              .join(", ")}
            .
          </p>
        )}

        {skippedFileCount > 0 && (
          <p className="text-xs leading-5 text-stone-500">
            Đã bỏ qua {skippedFileCount} tệp không phải ảnh trong cây folder.
          </p>
        )}

        {excelError && (
          <p
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm leading-5 text-red-700"
          >
            {excelError}
          </p>
        )}

        {batchError && (
          <p
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm leading-5 text-red-700"
          >
            {batchError}
          </p>
        )}

        {scheduleError && (
          <p
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm leading-5 text-red-700"
          >
            {scheduleError}
          </p>
        )}

        {folders.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                Đối chiếu trước khi xuất ({folders.length} folder ·{" "}
                {totalImageCount} ảnh)
              </h3>
              <span className="text-[11px] text-stone-400">
                Mọi dòng địa chỉ và thời gian đều sửa được trước khi xuất
              </span>
            </div>

            {folders.map((folder) => {
              const brokenCount = folder.images.filter(
                (image) => image.decodeError !== null,
              ).length;
              const exportableInFolder = folder.images.length - brokenCount;

              return (
                <article
                  key={folder.folderNumber}
                  className={`rounded-2xl border p-4 ${
                    folder.missingAddress
                      ? "border-amber-300 bg-amber-50/70"
                      : "border-stone-200 bg-stone-50/60"
                  }`}
                >
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-semibold text-stone-900">
                      Folder {folder.folderNumber}
                    </h4>
                    <span className="text-xs text-stone-500">
                      ({folder.label})
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        folder.missingAddress
                          ? "bg-amber-100 text-amber-800"
                          : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {folder.missingAddress
                        ? "Thiếu trong Excel — nhập tay"
                        : "Địa chỉ từ Excel"}
                    </span>
                    <span className="ml-auto text-xs text-stone-500">
                      {exportableInFolder} ảnh xuất được
                      {brokenCount > 0 ? ` · ${brokenCount} ảnh lỗi` : ""}
                    </span>
                  </div>

                  <div className="mb-3 grid gap-2 sm:grid-cols-3">
                    {folder.addressLines.map((value, lineIndex) => (
                      <div key={lineIndex}>
                        <label
                          htmlFor={`batch-address-${folder.folderNumber}-${lineIndex}`}
                          className="mb-1 block text-[11px] font-medium text-stone-500"
                        >
                          Dòng {lineIndex + 2}
                          {lineIndex === 0
                            ? " — số nhà, đường"
                            : lineIndex === 1
                              ? " — xã/phường, quận/huyện"
                              : " — tỉnh/thành phố"}
                        </label>
                        <input
                          id={`batch-address-${folder.folderNumber}-${lineIndex}`}
                          type="text"
                          value={value}
                          disabled={isExportingBatch}
                          onChange={(event) =>
                            handleBatchAddressChange(
                              folder.folderNumber,
                              lineIndex,
                              event.target.value,
                            )
                          }
                          placeholder={ADDRESS_PLACEHOLDERS[lineIndex]}
                          className="block w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 transition-colors placeholder:text-stone-400 focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </div>
                    ))}
                  </div>

                  <ul
                    className="space-y-1.5"
                    aria-label={`Ảnh trong folder ${folder.folderNumber}`}
                  >
                    {folder.images.map((image, imageIndex) => (
                      <li
                        key={image.id}
                        className="flex flex-col gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p
                            className="truncate text-xs font-medium text-stone-800"
                            title={image.name}
                          >
                            <span className="mr-2 font-mono text-[11px] text-stone-400">
                              {imageIndex + 1}.
                            </span>
                            {image.name}
                          </p>
                          {image.decodeError ? (
                            <p className="mt-0.5 text-[11px] leading-4 text-red-600">
                              Lỗi ảnh: {image.decodeError}
                            </p>
                          ) : (
                            <p className="mt-0.5 font-mono text-[11px] text-stone-400">
                              {image.width && image.height
                                ? `${image.width} × ${image.height} px`
                                : "Ảnh hợp lệ"}
                            </p>
                          )}
                        </div>

                        {image.decodeError === null && (
                          <div className="shrink-0">
                            <label
                              htmlFor={`batch-time-${folder.folderNumber}-${imageIndex}`}
                              className="sr-only"
                            >
                              Thời gian cho {image.name}
                            </label>
                            <input
                              id={`batch-time-${folder.folderNumber}-${imageIndex}`}
                              type="datetime-local"
                              step={1}
                              value={image.timestampValue}
                              disabled={isExportingBatch}
                              onChange={(event) =>
                                handleBatchTimestampChange(
                                  folder.folderNumber,
                                  image.id,
                                  event.target.value,
                                )
                              }
                              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900 transition-colors focus:border-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/10 disabled:bg-stone-100 disabled:text-stone-500"
                            />
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-2 border-t border-stone-100 pt-5 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={handleBatchExport}
            disabled={!canExportBatch}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400 sm:w-auto sm:px-5"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              className="size-4"
              aria-hidden="true"
            >
              <path
                d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {isExportingBatch
              ? "Đang xuất ZIP…"
              : `Xuất ZIP (${exportableCount} ảnh)`}
          </button>
          <button
            type="button"
            onClick={handleBatchClear}
            disabled={
              isExportingBatch ||
              (folders.length === 0 &&
                excelInfo === null &&
                excelError === null &&
                unmatchedSummaries.length === 0)
            }
            className="inline-flex w-full items-center justify-center rounded-xl border border-stone-300 bg-white px-4 py-3 text-sm font-semibold text-stone-800 transition-colors hover:border-stone-400 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400 sm:w-auto sm:px-5"
          >
            Xóa batch
          </button>
          <span className="text-[11px] leading-5 text-stone-400 sm:ml-auto">
            ZIP: folder số / tên ảnh gốc · JPEG chất lượng{" "}
            {Math.round(JPEG_QUALITY * 100)}%
          </span>
        </div>

        {exportProgress && (
          <div role="status" className="space-y-1.5">
            <p className="text-xs font-medium text-stone-700">
              Đang xuất {exportProgress.done}/{exportProgress.total} ảnh…
            </p>
            <progress
              value={exportProgress.done}
              max={exportProgress.total}
              className="h-2 w-full accent-stone-900"
            />
          </div>
        )}

        {exportResult && (
          <div
            role="status"
            className="space-y-2 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-3 text-xs leading-5 text-stone-700"
          >
            <p className="font-medium text-stone-900">
              {exportResult.archiveFileName
                ? `Đã xuất ${exportResult.exportedCount}/${exportResult.totalImages} ảnh vào ${exportResult.archiveFileName}.`
                : `Không xuất được ảnh nào (${exportResult.totalImages} ảnh, ${exportResult.errors.length} lỗi).`}
            </p>

            {exportResult.errors.length > 0 && (
              <div>
                <p className="font-medium text-red-700">
                  Ảnh lỗi ({exportResult.errors.length}):
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-red-700">
                  {exportResult.errors.map((item, index) => (
                    <li key={`${item.folderNumber}-${item.imageName}-${index}`}>
                      Folder {item.folderNumber} · {item.imageName}:{" "}
                      {item.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {exportResult.missingAddressFolders.length > 0 && (
              <div className="text-amber-800">
                <p className="font-medium">
                  Folder không có dòng địa chỉ trong Excel (
                  {exportResult.missingAddressFolders.length}):
                </p>
                <p>
                  {exportResult.missingAddressFolders
                    .map(
                      (folder) =>
                        `Folder ${folder.folderNumber} (${
                          folder.hasManualAddress
                            ? "đã nhập tay"
                            : "để trống địa chỉ"
                        })`,
                    )
                    .join(", ")}
                  .
                </p>
              </div>
            )}

            {exportResult.unmatchedGroups.length > 0 && (
              <p className="text-amber-800">
                Nhóm không nhận diện được số folder (đã bỏ qua):{" "}
                {exportResult.unmatchedGroups
                  .map((group) => `${group.label} (${group.imageCount} ảnh)`)
                  .join(", ")}
                .
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
