import { Suspense } from "react";
import { connection } from "next/server";
import AccessGate from "@/components/AccessGate";
import OverlayEditor from "@/components/OverlayEditor";
import { isAuthRequired } from "@/lib/apiAuth";

async function EditorGate() {
  await connection();
  return (
    <AccessGate authRequired={isAuthRequired()}>
      <OverlayEditor />
    </AccessGate>
  );
}

export default function Home() {
  return (
    <main className="min-h-dvh bg-[#f4f1ea] text-stone-900">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-5 py-8 sm:px-8 sm:py-10 lg:py-14">
        <header className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-stone-300/80 bg-white/60 px-3 py-1 text-[11px] font-medium uppercase tracking-[0.16em] text-stone-600">
              <span
                className="size-1.5 rounded-full bg-emerald-500"
                aria-hidden="true"
              />
              Canvas · SQLite · Drive
            </p>
            <h1 className="text-3xl font-semibold tracking-[-0.03em] text-stone-950 sm:text-4xl lg:text-[2.75rem]">
              Photo Timestamp Overlay
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600 sm:text-base">
              Chèn thời gian và địa chỉ vào ảnh theo khung chuẩn 960 × 1280, xem
              trước tức thì và tải về JPG chất lượng cao. Ảnh gốc đã lưu được
              lưu trên Drive qua máy chủ; ảnh overlay được tạo trên trình duyệt.
            </p>
          </div>

          <dl className="hidden shrink-0 gap-6 text-right text-xs text-stone-500 sm:flex">
            <div>
              <dt className="uppercase tracking-wider text-stone-400">
                Khung chuẩn
              </dt>
              <dd className="mt-1 font-mono text-sm text-stone-800">
                960 × 1280
              </dd>
            </div>
            <div>
              <dt className="uppercase tracking-wider text-stone-400">
                Định dạng xuất
              </dt>
              <dd className="mt-1 font-mono text-sm text-stone-800">
                JPEG · chất lượng cao
              </dd>
            </div>
          </dl>
        </header>

        <Suspense
          fallback={
            <p
              role="status"
              className="rounded-3xl border border-stone-200 bg-white p-5 text-sm text-stone-600"
            >
              Đang kiểm tra truy cập máy chủ…
            </p>
          }
        >
          <EditorGate />
        </Suspense>

        <footer className="flex flex-col gap-1 border-t border-stone-200 pt-5 text-xs text-stone-500 sm:flex-row sm:items-center sm:justify-between">
          <p>
            Hàng đợi nhiều ảnh · xuất ZIP · bốn dòng overlay · lưu phiên qua SQLite và Drive.
          </p>
          <p>Next.js · Canvas 2D · Tailwind CSS</p>
        </footer>
      </div>
    </main>
  );
}
