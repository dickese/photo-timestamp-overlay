"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { newSessionId } from "@/lib/apiSessionRepository";
import { addressCompositionsPath, catalogError, loadCompositionWithAddress, reuseComposition } from "@/lib/compositionCatalog";
import { AddressInformation } from "./AddressCompositionCards";
import OriginalPhotoPreview from "./OriginalPhotoPreview";

export default function CompositionDetail({ compositionId }: { compositionId: string }) {
  const router = useRouter();
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadCompositionWithAddress>> | { error: string } | null>(null);
  const [reuseError, setReuseError] = useState("");
  const [creating, setCreating] = useState(false);
  const reuseId = useRef<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    loadCompositionWithAddress(compositionId, request.signal).then((data) => {
      if (!request.signal.aborted) setResult(data);
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setResult({ error: catalogError(error) });
    });
    return () => request.abort();
  }, [compositionId]);

  async function reuse() {
    if (creating) return;
    setCreating(true);
    setReuseError("");
    try {
      const { composition } = await reuseComposition(compositionId, reuseId.current ??= newSessionId());
      router.push(`/?${new URLSearchParams({ composition: composition.id })}#composition-heading`);
    } catch (error) {
      setReuseError(catalogError(error));
      setCreating(false);
    }
  }

  if (!result) return <p role="status">Đang tải chi tiết composition…</p>;
  if ("error" in result) return <p role="alert" className="text-red-700">Chi tiết composition: {result.error}</p>;
  const { composition, address } = result;

  return (
    <article className="space-y-5 rounded-3xl bg-white p-5">
      <OriginalPhotoPreview key={composition.photoId} photoId={composition.photoId} />
      <AddressInformation address={address} />
      <dl className="space-y-3 text-sm">
        <div><dt className="font-semibold">Thời gian overlay</dt><dd aria-label="Thời gian overlay">{composition.overlayTimestamp || "Chưa chọn"}</dd></div>
        <div><dt className="font-semibold">Mẫu overlay (tham chiếu)</dt><dd>4 dòng</dd></div>
        <div><dt className="font-semibold">Cấu hình overlay (tham chiếu)</dt>
          <dd><pre className="mt-1 overflow-auto rounded-lg bg-stone-100 p-3">{JSON.stringify(composition.overlayConfig, null, 2)}</pre></dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" disabled={creating} onClick={() => void reuse()} className="rounded-lg bg-stone-900 px-3 py-2 font-medium text-white disabled:opacity-50">
          {creating ? "Đang tạo composition…" : "Tạo composition mới từ ảnh và địa chỉ này"}
        </button>
        <a href={addressCompositionsPath(address.id)} className="underline">Quay lại danh sách composition theo địa chỉ</a>
      </div>
      {reuseError && <p role="alert" className="text-sm text-red-700">Không tạo được composition: {reuseError}</p>}
    </article>
  );
}
