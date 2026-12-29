"use client";

import { useEffect, useState } from "react";
import { apiJson } from "@/lib/clientApi";
import { addressApiPath, catalogError, loadAddressCompositions } from "@/lib/compositionCatalog";
import type { Composition, SavedAddress } from "@/types/persistence";
import { AddressInformation, CompositionCards } from "./AddressCompositionCards";

const pageSize = 6;
const button = "rounded-lg border border-stone-300 px-3 py-2 text-sm hover:bg-stone-100 disabled:opacity-50";

export default function AddressCompositions({ addressId }: { addressId: string }) {
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const cursor = cursors.at(-1);
  const [address, setAddress] = useState<SavedAddress | null>(null);
  const [result, setResult] = useState<{ items: Composition[]; nextCursor: string | null } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    const signal = request.signal;
    Promise.all([
      apiJson<{ address: SavedAddress }>(addressApiPath(addressId), { signal }),
      loadAddressCompositions(addressId, pageSize, signal, cursor),
    ]).then(([{ address }, page]) => {
      if (signal.aborted) return;
      setAddress(address);
      setResult(page);
    }).catch((error: unknown) => {
      if (!signal.aborted) setResult({ error: catalogError(error) });
    });
    return () => request.abort();
  }, [addressId, attempt, cursor]);

  function changePage(next: Array<string | undefined>) {
    setResult(null);
    setCursors(next);
  }

  return (
    <div className="space-y-5 rounded-3xl bg-white p-5">
      {address && <AddressInformation address={address} />}
      {!result ? <p role="status">Đang tải composition…</p> : "error" in result ? (
        <div className="space-y-2">
          <p role="alert" className="text-red-700">{result.error}</p>
          <button type="button" className={button} onClick={() => { setResult(null); setAttempt((value) => value + 1); }}>Thử lại</button>
        </div>
      ) : <CompositionCards items={result.items} />}
      <nav aria-label="Phân trang composition" className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={!result || cursors.length === 1} onClick={() => changePage(cursors.slice(0, -1))}>Trang trước</button>
        <span role="status" className="text-sm">Trang {cursors.length}</span>
        <button type="button" className={button} disabled={!result || !("nextCursor" in result) || !result.nextCursor} onClick={() => {
          if (result && "nextCursor" in result && result.nextCursor) changePage([...cursors, result.nextCursor]);
        }}>Trang tiếp</button>
      </nav>
    </div>
  );
}
