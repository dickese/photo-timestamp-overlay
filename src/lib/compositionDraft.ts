import { apiJson, jsonRequest } from "./clientApi";
import type { Composition, CreateCompositionInput } from "../types/persistence";

export type CompositionDraft = Required<Pick<CreateCompositionInput, "photoId" | "addressId" | "overlayTimestamp" | "overlayConfig">>;

export async function originalPhotoCorrelationKey(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Mở ứng dụng qua localhost hoặc HTTPS để tải ảnh gốc.");
  const bytesHash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const toHex = (digest: ArrayBuffer) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  // Bind MIME and size without making the Drive appProperty longer for unusual MIME types.
  const identity = new TextEncoder().encode(JSON.stringify([file.type, file.size, toHex(bytesHash)]));
  return `composition-photo:v1:${toHex(await crypto.subtle.digest("SHA-256", identity))}`;
}

export function scheduleCompositionSave(
  id: string,
  draft: CompositionDraft,
  onStart: () => void,
  onSaved: (result: { composition: Composition }) => void,
  onError: (error: unknown) => void,
  onFinish: () => void,
): () => void {
  const timer = setTimeout(() => {
    onStart();
    void apiJson<{ composition: Composition }>(`/api/compositions/${encodeURIComponent(id)}`, jsonRequest("PATCH", draft))
      .then(onSaved, onError).finally(onFinish);
  }, 400);
  return () => clearTimeout(timer);
}
