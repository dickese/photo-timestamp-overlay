import { connection } from "next/server";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { isAuthRequired } from "@/lib/apiAuth";
import AccessGate from "./AccessGate";

async function BrowseAccess({ children }: { children: ReactNode }) {
  await connection();
  return <AccessGate authRequired={isAuthRequired()}>{children}</AccessGate>;
}

export default function CompositionBrowsePage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="min-h-dvh bg-[#f4f1ea] px-5 py-8 text-stone-900">
      <div className="mx-auto max-w-5xl space-y-5">
        <Link href="/" className="text-sm underline">Về editor</Link>
        <h1 className="text-3xl font-semibold">{title}</h1>
        <Suspense fallback={<p role="status">Đang kiểm tra truy cập máy chủ…</p>}>
          <BrowseAccess>{children}</BrowseAccess>
        </Suspense>
      </div>
    </main>
  );
}
