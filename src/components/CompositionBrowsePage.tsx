import { connection } from "next/server";
import type { ReactNode } from "react";
import { isAuthRequired } from "@/lib/apiAuth";
import AccessGate from "./AccessGate";

export default async function CompositionBrowsePage({ title, children }: { title: string; children: ReactNode }) {
  await connection();
  return (
    <main className="min-h-dvh bg-[#f4f1ea] px-5 py-8 text-stone-900">
      <div className="mx-auto max-w-5xl space-y-5">
        <a href="/" className="text-sm underline">Về editor</a>
        <h1 className="text-3xl font-semibold">{title}</h1>
        <AccessGate authRequired={isAuthRequired()}>{children}</AccessGate>
      </div>
    </main>
  );
}
