export async function contentFingerprint(blob: Blob, mimeType: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Mở ứng dụng qua localhost hoặc HTTPS để tải tệp gốc.");
  const toHex = (digest: ArrayBuffer) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const bytesHash = toHex(await subtle.digest("SHA-256", await blob.arrayBuffer()));
  // Bind MIME and size without making the Drive appProperty longer for unusual MIME types.
  const identity = new TextEncoder().encode(JSON.stringify([mimeType, blob.size, bytesHash]));
  return toHex(await subtle.digest("SHA-256", identity));
}

export async function sessionContentKey(blob: Blob, mimeType: string, kind: "image" | "excel"): Promise<string> {
  return `session-content:v1:${kind}:${await contentFingerprint(blob, mimeType)}`;
}
