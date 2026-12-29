"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { canvasToJpegBlob, canvasToPngBlob, PNG_MIME_TYPE, renderPhotoOverlay } from "@/lib/canvasRenderer";
import { apiFetch, apiJson, jsonRequest } from "@/lib/clientApi";
import { loadCompositionWithAddress, loadLinkedComposition } from "@/lib/compositionCatalog";
import { createCompositionSaveScheduler, originalPhotoCorrelationKey, type CompositionDraft as Draft } from "@/lib/compositionDraft";
import { newSessionId } from "@/lib/apiSessionRepository";
import { PersistenceError } from "@/lib/persistenceErrors";
import { DEFAULT_OVERLAY_CONFIG } from "@/types/overlay";
import type { Composition, OriginalPhoto, SavedAddress } from "@/types/persistence";

type AddressFields = Pick<SavedAddress, "streetLine" | "wardName" | "provinceName">;
type Props = {
  decodeImage: (blob: Blob) => Promise<{ image: HTMLImageElement; url: string } | null>;
  formatInputDate: (date: Date) => string;
  parseInputDate: (value: string) => Date | null;
  downloadName: (date: Date | null) => string;
};

const emptyAddress = { streetLine: "", wardName: "", provinceName: "" };
const emptyDraft: Draft = { photoId: "", addressId: "", overlayTimestamp: "", overlayConfig: DEFAULT_OVERLAY_CONFIG };
const inputClass = "block w-full rounded-lg border border-stone-300 bg-white p-2 text-sm text-stone-900";
const buttonClass = "rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50";

function message(error: unknown): string {
  return error instanceof PersistenceError ? `[${error.code}] ${error.message}` : error instanceof Error ? error.message : "Thao tác thất bại.";
}

function description(address: SavedAddress): string {
  return [address.streetLine, address.wardName, address.provinceName].join(", ");
}

function replaceItem<T extends { id: string }>(items: T[], item: T): T[] {
  return [item, ...items.filter(({ id }) => id !== item.id)];
}

async function list(signal: AbortSignal) {
  const [photos, addresses, compositions] = await Promise.all([
    apiJson<{ items: OriginalPhoto[] }>("/api/photos", { signal }),
    apiJson<{ items: SavedAddress[] }>("/api/addresses", { signal }),
    apiJson<{ items: Composition[] }>("/api/compositions", { signal }),
  ]);
  return { photos: photos.items, addresses: addresses.items, compositions: compositions.items };
}

type InitialResult = { id: string; attempt: number } & (
  | { status: "loaded"; composition: Composition; address: SavedAddress }
  | { status: "missing" }
  | { status: "error"; error: string }
);

export default function CompositionPanel({ decodeImage, formatInputDate, parseInputDate, downloadName }: Props) {
  const initialId = useSearchParams().get("composition");
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof list>>>({ photos: [], addresses: [], compositions: [] });
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [listError, setListError] = useState("");
  const [initialAttempt, setInitialAttempt] = useState(0);
  const [initialResult, setInitialResult] = useState<InitialResult | null>(null);
  const [compositionId, setCompositionId] = useState("");
  const [selectedComposition, setSelectedComposition] = useState("");
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saved, setSaved] = useState<Draft | null>(null);
  const [failed, setFailed] = useState<{ draft: Draft; error: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [addressFields, setAddressFields] = useState<AddressFields>(emptyAddress);
  const [operation, setOperation] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [preview, setPreview] = useState<{ photoId: string; attempt: number; image?: HTMLImageElement; error?: string } | null>(null);
  const [renderFailure, setRenderFailure] = useState<{ draft: Draft; error: string } | null>(null);
  const [notice, setNotice] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const creation = useRef<{ draft: Draft; id: string } | null>(null);
  const addressCreation = useRef<{ fields: AddressFields; id: string } | null>(null);

  const initial = initialResult?.id === initialId && initialResult.attempt === initialAttempt ? initialResult : null;
  const initialPending = Boolean(initialId && !initial);
  // The linked records may be outside the current catalog page, or the list request may fail.
  const addresses = initial?.status === "loaded" && !catalog.addresses.some(({ id }) => id === initial.address.id)
    ? [initial.address, ...catalog.addresses] : catalog.addresses;
  const compositions = initial?.status === "loaded" && !catalog.compositions.some(({ id }) => id === initial.composition.id)
    ? [initial.composition, ...catalog.compositions] : catalog.compositions;
  const { photoId, addressId, overlayTimestamp } = draft;
  const address = addresses.find(({ id }) => id === addressId);
  const completedPhotos = catalog.photos.filter(({ uploadState }) => uploadState === "completed");
  const photoOutsideList = photoId && !completedPhotos.some(({ id }) => id === photoId);
  const dirty = Boolean(compositionId && draft !== saved);
  const validDate = Boolean(parseInputDate(overlayTimestamp));
  const validDraft = Boolean(photoId && addressId && validDate);
  const visiblePreview = preview?.photoId === photoId && preview.attempt === previewAttempt ? preview : null;
  const image = visiblePreview?.image;

  const applyComposition = useCallback((composition: Composition) => {
    const next: Draft = { photoId: composition.photoId, addressId: composition.addressId, overlayConfig: composition.overlayConfig,
      overlayTimestamp: composition.overlayTimestamp };
    setDraft(next);
    setSaved(next);
    setFailed(null);
    setCompositionId(composition.id);
    setSelectedComposition(composition.id);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    list(abort.signal).then((catalog) => {
      if (abort.signal.aborted) return;
      setCatalog(catalog);
    }).catch((error: unknown) => { if (!abort.signal.aborted) setListError(message(error)); });
    return () => abort.abort();
  }, [catalogAttempt]);

  useEffect(() => {
    if (!initialId) return;
    const abort = new AbortController();
    const request = { id: initialId, attempt: initialAttempt };
    loadLinkedComposition(initialId, abort.signal).then((linked) => {
      if (abort.signal.aborted) return;
      if (linked) {
        applyComposition(linked.composition);
        setInitialResult({ ...request, status: "loaded", ...linked });
      } else {
        setInitialResult({ ...request, status: "missing" });
      }
    }).catch((error: unknown) => {
      if (!abort.signal.aborted) setInitialResult({ ...request, status: "error", error: message(error) });
    });
    return () => abort.abort();
  }, [applyComposition, initialAttempt, initialId]);

  useEffect(() => {
    if (!photoId) return;
    const abort = new AbortController();
    let url: string | undefined;
    void (async () => {
      try {
        const response = await apiFetch(`/api/photos/${encodeURIComponent(photoId)}/content`, { signal: abort.signal });
        const decoded = await decodeImage(await response.blob());
        if (abort.signal.aborted) {
          if (decoded) URL.revokeObjectURL(decoded.url);
          return;
        }
        if (!decoded) throw new Error("Không đọc được ảnh gốc.");
        url = decoded.url;
        setPreview({ photoId, attempt: previewAttempt, image: decoded.image });
      } catch (error) {
        if (!abort.signal.aborted) setPreview({ photoId, attempt: previewAttempt, error: message(error) });
      }
    })();
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [photoId, previewAttempt, decodeImage]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    const frame = requestAnimationFrame(() => {
      try {
        renderPhotoOverlay(canvas, image, parseInputDate(draft.overlayTimestamp),
          address ? [address.streetLine, address.wardName, address.provinceName] : [], draft.overlayConfig);
        setRenderFailure(null);
      } catch (error) {
        setRenderFailure({ draft, error: message(error) });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [address, draft, image, parseInputDate]);

  const [saveScheduler] = useState(createCompositionSaveScheduler);
  useEffect(() => saveScheduler.cancel, [saveScheduler]);
  useEffect(() => {
    if (!compositionId || !dirty || !validDraft || saving || failed?.draft === draft) {
      saveScheduler.cancel();
      return;
    }
    saveScheduler.schedule(compositionId, draft, () => setSaving(true), ({ composition }) => {
      setSaved(draft);
      setFailed(null);
      setCatalog((previous) => ({ ...previous, compositions: replaceItem(previous.compositions, composition) }));
    }, (error) => setFailed({ draft, error: message(error) }), () => setSaving(false));
  }, [compositionId, dirty, draft, failed, saveScheduler, saving, validDraft]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function update(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  async function run(label: string, work: () => Promise<void>) {
    if (operation) return;
    setOperation(label);
    setActionError("");
    setNotice("");
    try { await work(); } catch (error) { setActionError(`${label}: ${message(error)}`); }
    finally { setOperation(null); }
  }

  function upload() {
    if (!file) return;
    void run("Tải ảnh gốc lên", async () => {
      const key = await originalPhotoCorrelationKey(file);
      const decoded = await decodeImage(file);
      if (!decoded) throw new Error("Tệp không phải ảnh được hỗ trợ.");
      const body = new FormData();
      body.set("file", file);
      body.set("correlationKey", key);
      body.set("width", String(decoded.image.naturalWidth));
      body.set("height", String(decoded.image.naturalHeight));
      URL.revokeObjectURL(decoded.url);
      const { photo } = await apiJson<{ photo: OriginalPhoto }>("/api/photos", { method: "POST", body });
      setCatalog((previous) => ({ ...previous, photos: replaceItem(previous.photos, photo) }));
      update({ photoId: photo.id, overlayTimestamp: overlayTimestamp || formatInputDate(new Date(file.lastModified)) });
      setNotice("Đã chọn ảnh gốc.");
    });
  }

  function createAddress() {
    void run("Tạo địa chỉ", async () => {
      if (addressCreation.current?.fields !== addressFields) addressCreation.current = { fields: addressFields, id: newSessionId() };
      const { address: created } = await apiJson<{ address: SavedAddress }>("/api/addresses",
        jsonRequest("POST", { ...addressFields, id: addressCreation.current.id }));
      setCatalog((previous) => ({ ...previous, addresses: replaceItem(previous.addresses, created) }));
      update({ addressId: created.id });
      setAddressFields(emptyAddress);
      setNotice("Đã lưu và áp dụng địa chỉ.");
    });
  }

  function createComposition() {
    void run("Tạo composition", async () => {
      if (creation.current?.draft !== draft) creation.current = { draft, id: newSessionId() };
      const { composition } = await apiJson<{ composition: Composition }>("/api/compositions",
        jsonRequest("POST", { ...draft, id: creation.current.id }));
      setCatalog((previous) => ({ ...previous, compositions: replaceItem(previous.compositions, composition) }));
      applyComposition(composition);
    });
  }

  function mayLeave() {
    return !dirty || window.confirm("Composition còn thay đổi chưa lưu. Bỏ bản nháp này?");
  }

  function dismissLink() {
    const url = new URL(window.location.href);
    url.searchParams.delete("composition");
    window.history.replaceState(null, "", url);
  }

  function openComposition() {
    if (!selectedComposition || !mayLeave()) return;
    void run("Mở composition", async () => {
      const { composition, address: loaded } = await loadCompositionWithAddress(selectedComposition);
      setCatalog((previous) => ({ ...previous, addresses: replaceItem(previous.addresses, loaded) }));
      applyComposition(composition);
    });
  }

  function output(copy: boolean) {
    if (!image) return;
    void run(copy ? "Sao chép ảnh" : "Tải JPG", async () => {
      const canvas = document.createElement("canvas");
      const timestamp = parseInputDate(overlayTimestamp);
      renderPhotoOverlay(canvas, image, timestamp,
        address ? [address.streetLine, address.wardName, address.provinceName] : [], draft.overlayConfig);
      if (copy) {
        if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("Trình duyệt không hỗ trợ sao chép ảnh.");
        await navigator.clipboard.write([new ClipboardItem({ [PNG_MIME_TYPE]: canvasToPngBlob(canvas) })]);
        setNotice("Đã sao chép ảnh PNG.");
      } else {
        const url = URL.createObjectURL(await canvasToJpegBlob(canvas));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = downloadName(timestamp);
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    });
  }

  return (
    <section aria-labelledby="composition-heading" className="space-y-4 rounded-3xl border border-stone-200 bg-white p-5 sm:p-6">
      <h2 id="composition-heading" className="text-lg font-semibold">Composition</h2>
      <p className="text-sm text-stone-600">Lưu ảnh gốc và địa chỉ để tái sử dụng. Ảnh có overlay chỉ được tạo khi xem hoặc xuất.</p>
      {initialPending && <p role="status" className="text-sm">Đang mở composition…</p>}
      {listError && <p role="alert" className="text-sm text-red-700">Đọc danh sách: {listError} <button type="button" className={buttonClass} disabled={!!operation || saving}
        onClick={() => { setListError(""); setCatalogAttempt((value) => value + 1); }}>Thử lại</button></p>}
      {(initial?.status === "missing" || initial?.status === "error") && (
        <p role="alert" className="text-sm text-red-700">
          {initial.status === "missing" ? "Không tìm thấy composition đã chọn." : `Mở composition: ${initial.error}`} {" "}
          <button type="button" className={buttonClass} onClick={dismissLink}>Bỏ qua liên kết</button>
          {initial.status === "error" && <button type="button" className={buttonClass} disabled={!!operation || saving}
            onClick={() => { if (mayLeave()) setInitialAttempt((value) => value + 1); }}>Thử mở lại</button>}
        </p>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <fieldset disabled={!!operation || initialPending} className="min-w-0 space-y-4">
          <legend className="sr-only">Thông tin composition</legend>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-48 flex-1 text-sm">Composition đã lưu
              <select className={inputClass} value={selectedComposition} onChange={(event) => setSelectedComposition(event.target.value)}>
                <option value="">Chọn composition</option>
                {compositions.map((item) => <option key={item.id} value={item.id}>{item.overlayTimestamp || "Chưa chọn thời gian"} · {item.id.slice(0, 8)}</option>)}
              </select>
            </label>
            <button className={buttonClass} type="button" disabled={saving || !selectedComposition} onClick={openComposition}>Mở</button>
            <button className={buttonClass} type="button" disabled={saving} onClick={() => {
              if (!mayLeave()) return;
              setCompositionId(""); setSelectedComposition(""); setDraft(emptyDraft); setSaved(null); setFailed(null); setActionError("");
            }}>Bản nháp mới</button>
          </div>
          <label className="block text-sm">Ảnh gốc đã lưu
            <select className={inputClass} value={photoId} onChange={(event) => update({ photoId: event.target.value })}>
              <option value={photoOutsideList ? photoId : ""}>
                {photoOutsideList ? `Ảnh hiện tại · ${photoId.slice(0, 8)}` : "Chọn ảnh"}
              </option>
              {completedPhotos.map((item) =>
                <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString("vi-VN")} · {item.id.slice(0, 8)}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-48 flex-1 text-sm">Tệp ảnh gốc
              <input className={inputClass} type="file" accept="image/*" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            </label>
            <button className={buttonClass} type="button" disabled={!file} onClick={upload}>Tải ảnh lên</button>
          </div>
          <label className="block text-sm">Địa chỉ đã lưu
            <select className={inputClass} value={addressId} onChange={(event) => update({ addressId: event.target.value })}>
              <option value="">Chọn địa chỉ</option>
              {addresses.map((item) => <option key={item.id} value={item.id}>{description(item)}</option>)}
            </select>
          </label>
          <details className="rounded-xl bg-stone-50 p-3 text-sm">
            <summary className="cursor-pointer font-medium">Thêm địa chỉ</summary>
            {([["streetLine", "Số nhà, đường"], ["wardName", "Phường / xã"], ["provinceName", "Tỉnh / thành phố"]] as const).map(([key, label]) => (
              <label key={key} className="mt-2 block">{label}<input className={inputClass} value={addressFields[key]}
                onChange={(event) => setAddressFields({ ...addressFields, [key]: event.target.value })} /></label>
            ))}
            <button className={`${buttonClass} mt-2`} type="button" disabled={Object.values(addressFields).some((value) => !value.trim())} onClick={createAddress}>Lưu địa chỉ</button>
          </details>
          <label className="block text-sm">Thời gian overlay
            <input className={inputClass} type="datetime-local" step="1" value={overlayTimestamp}
              onChange={(event) => update({ overlayTimestamp: event.target.value })} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-stone-600">Mẫu overlay: 4 dòng</span>
            <button className={buttonClass} type="button" onClick={() => update({ overlayConfig: DEFAULT_OVERLAY_CONFIG })}>Khôi phục cài đặt mặc định</button>
          </div>
          {!compositionId && <button className={buttonClass} type="button" disabled={!validDraft} onClick={createComposition}>Tạo composition</button>}
        </fieldset>
        <div className="min-w-0 space-y-3">
          <div className="grid min-h-56 place-items-center rounded-xl bg-stone-900 p-3 text-sm text-white">
            <canvas ref={canvasRef} hidden={!image} className="max-h-[540px] max-w-full object-contain" aria-label="Xem trước composition" />
            {!image && <p>{!photoId ? "Chưa chọn ảnh" : visiblePreview?.error ? "Không tải được ảnh" : "Đang tải ảnh…"}</p>}
          </div>
          {visiblePreview?.error && <p role="alert" className="text-sm text-red-700">Tải ảnh gốc: {visiblePreview.error} <button type="button" className={buttonClass} onClick={() => setPreviewAttempt((value) => value + 1)}>Thử tải lại ảnh</button></p>}
          {renderFailure?.draft === draft && <p role="alert" className="text-sm text-red-700">Xem trước: {renderFailure.error}</p>}
          <div className="flex flex-wrap gap-2">
            <button className={buttonClass} type="button" disabled={!image || !validDraft || !!operation} onClick={() => output(false)}>Tải JPG composition</button>
            <button className={buttonClass} type="button" disabled={!image || !validDraft || !!operation} onClick={() => output(true)}>Sao chép composition</button>
          </div>
          {compositionId && <p role="status" className="text-sm">{saving ? "Đang lưu…" : !dirty ? "Đã lưu composition" :
            failed?.draft === draft ? "Chưa lưu — thay đổi được giữ trong bộ nhớ." : !validDraft ? "Chưa lưu — hãy chọn ảnh, địa chỉ và thời gian hợp lệ." : "Có thay đổi chưa lưu."}</p>}
          {failed?.draft === draft && <p role="alert" className="text-sm text-red-700">Lưu composition: {failed.error} <button type="button" className={buttonClass} onClick={() => setFailed(null)}>Thử lưu lại</button></p>}
          {actionError && <p role="alert" className="text-sm text-red-700">{actionError} Bạn có thể thực hiện lại thao tác.</p>}
          {(operation || notice) && <p role="status" className="text-sm">{operation ? `${operation}…` : notice}</p>}
        </div>
      </div>
    </section>
  );
}
