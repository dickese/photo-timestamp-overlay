"use client";

import { useEffect, useState, type FormEvent } from "react";
import { addressCompositionsPath, catalogError, loadAddressCompositions, searchAddresses } from "@/lib/compositionCatalog";
import type { Composition, SavedAddress } from "@/types/persistence";
import { AddressInformation, CompositionCards } from "./AddressCompositionCards";

const button = "rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm hover:bg-stone-100 disabled:opacity-50";

function RecentCompositions({ addressId }: { addressId: string }) {
  const [result, setResult] = useState<{ items: Composition[] } | { error: string } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    loadAddressCompositions(addressId, 3, request.signal).then(({ items }) => {
      if (!request.signal.aborted) setResult({ items });
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setResult({ error: catalogError(error) });
    });
    return () => request.abort();
  }, [addressId]);

  return (
    <section aria-labelledby="recent-compositions-heading" className="space-y-3">
      <h2 id="recent-compositions-heading" className="font-semibold">Recent compositions</h2>
      {result ? "items" in result ? <CompositionCards items={result.items} />
        : <p role="alert" className="text-sm text-red-700">{result.error}</p>
        : <p role="status" className="text-sm">Đang tải composition…</p>}
      <a href={addressCompositionsPath(addressId)} target="_blank" rel="noopener" className="inline-block text-sm underline">View more (tab mới)</a>
    </section>
  );
}

export default function AddressSearch({ onSelect, disabled }: { onSelect: (address: SavedAddress) => void; disabled: boolean }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState<{ text: string } | null>(null);
  const [result, setResult] = useState<{ items: SavedAddress[] } | { error: string } | null>(null);
  const [selected, setSelected] = useState<SavedAddress | null>(null);

  useEffect(() => {
    if (!query) return;
    const request = new AbortController();
    searchAddresses(query.text, request.signal).then((value) => {
      if (!request.signal.aborted) setResult(value);
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setResult({ error: catalogError(error) });
    });
    return () => request.abort();
  }, [query]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(null);
    setSelected(null);
    setQuery({ text: text.trim() });
  }

  return (
    <section aria-labelledby="address-search-heading" className="space-y-4 rounded-3xl border border-stone-200 bg-white p-5 sm:p-6">
      <h2 id="address-search-heading" className="text-lg font-semibold">Tìm địa chỉ đã lưu</h2>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <label className="min-w-48 flex-1 text-sm">Từ khóa địa chỉ
          <input type="search" value={text} onChange={(event) => setText(event.target.value)} className="mt-1 block w-full rounded-lg border border-stone-300 bg-white p-2 text-sm" />
        </label>
        <button type="submit" className={button}>Tìm địa chỉ</button>
      </form>
      {query && !result && <p role="status" className="text-sm">Đang tìm địa chỉ…</p>}
      {result && ("error" in result ? <p role="alert" className="text-sm text-red-700">{result.error}</p>
        : result.items.length === 0 ? <p role="status" className="text-sm">Không tìm thấy địa chỉ phù hợp.</p>
        : <ul className="max-h-60 space-y-2 overflow-auto p-1">
          {result.items.map((address) => (
            <li key={address.id}><button type="button" className={button} aria-pressed={selected?.id === address.id} disabled={disabled}
              onClick={() => { onSelect(address); setSelected(address); }}>
              {[address.streetLine, address.wardName, address.provinceName].join(" · ")}
            </button></li>
          ))}
        </ul>)}
      {selected && <>
        <AddressInformation address={selected} />
        <RecentCompositions key={selected.id} addressId={selected.id} />
      </>}
    </section>
  );
}
