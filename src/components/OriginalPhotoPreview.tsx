"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/clientApi";
import { catalogError } from "@/lib/compositionCatalog";

export default function OriginalPhotoPreview({ photoId, lazy = false }: { photoId: string; lazy?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!lazy);
  const [result, setResult] = useState<{ url: string } | { error: string } | null>(null);

  useEffect(() => {
    if (visible || !frame.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const request = new AbortController();
    let url: string | undefined;
    void (async () => {
      try {
        const response = await apiFetch(`/api/photos/${encodeURIComponent(photoId)}/content`, { signal: request.signal });
        const blob = await response.blob();
        if (request.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setResult({ url });
      } catch (error) {
        if (!request.signal.aborted) setResult({ error: catalogError(error) });
      }
    })();
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [photoId, visible]);

  return (
    <div ref={frame} className={`grid place-items-center rounded-lg bg-stone-100 p-2 ${lazy ? "h-44" : "min-h-44"}`}>
      {result && "url" in result ? (
        // eslint-disable-next-line @next/next/no-img-element -- The authenticated bytes are already fetched; a blob URL cannot use Next image optimization.
        <img src={result.url} alt="Ảnh gốc không overlay" className={`max-w-full object-contain ${lazy ? "max-h-40" : "max-h-[70vh]"}`}
          onError={() => setResult({ error: "Không đọc được ảnh gốc." })} />
      ) : result ? <p role="alert" className="text-sm text-red-700">Ảnh gốc: {result.error}</p>
        : <p className="text-sm text-stone-600">{visible ? "Đang tải ảnh gốc…" : "Ảnh gốc"}</p>}
    </div>
  );
}
