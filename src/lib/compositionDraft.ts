import { apiJson, jsonRequest } from "./clientApi";
import { contentFingerprint } from "./contentFingerprint";
import type { Composition, CreateCompositionInput } from "../types/persistence";

export type CompositionDraft = Required<Pick<CreateCompositionInput, "photoId" | "addressId" | "overlayTimestamp" | "overlayConfig">>;

export async function originalPhotoCorrelationKey(file: File): Promise<string> {
  return `composition-photo:v1:${await contentFingerprint(file, file.type)}`;
}

export function createCompositionSaveScheduler() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }
  return {
    cancel,
    schedule(
      id: string,
      draft: CompositionDraft,
      onStart: () => void,
      onSaved: (result: { composition: Composition }) => void,
      onError: (error: unknown) => void,
      onFinish: () => void,
    ) {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        onStart();
        void apiJson<{ composition: Composition }>(`/api/compositions/${encodeURIComponent(id)}`, jsonRequest("PATCH", draft))
          .then(onSaved, onError).finally(onFinish);
      }, 400);
    },
  };
}
