import { compositionDetailPath } from "@/lib/compositionCatalog";
import type { Composition, SavedAddress } from "@/types/persistence";
import OriginalPhotoPreview from "./OriginalPhotoPreview";

export function AddressInformation({ address }: { address: SavedAddress }) {
  const withCode = (name: string, code: string | null) => [name, code].filter(Boolean).join(" · ");
  return (
    <section aria-labelledby="address-info-heading" className="space-y-2">
      <h2 id="address-info-heading" className="font-semibold">Address information</h2>
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <div><dt className="font-medium">Số nhà, đường</dt><dd>{address.streetLine}</dd></div>
        <div><dt className="font-medium">Phường / xã</dt><dd>{withCode(address.wardName, address.wardCode)}</dd></div>
        <div><dt className="font-medium">Tỉnh / thành phố</dt><dd>{withCode(address.provinceName, address.provinceCode)}</dd></div>
      </dl>
    </section>
  );
}

export function CompositionCards({ items }: { items: Composition[] }) {
  if (!items.length) return <p className="text-sm text-stone-600">Chưa có composition cho địa chỉ này.</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map(({ id, photoId, overlayTimestamp }) => (
        <li key={id} className="min-w-0 space-y-2 rounded-xl border border-stone-200 p-3 text-sm">
          <OriginalPhotoPreview key={photoId} photoId={photoId} lazy />
          <p className="break-words" aria-label="Thời gian overlay">{overlayTimestamp || "Chưa chọn thời gian overlay"}</p>
          <a className="underline" href={compositionDetailPath(id)} target="_blank" rel="noopener">Chi tiết composition (tab mới)</a>
        </li>
      ))}
    </ul>
  );
}
