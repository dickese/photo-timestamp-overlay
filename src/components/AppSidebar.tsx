"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  {
    href: "/overlay",
    label: "Tạo overlay",
    description: "Xem trước và nội dung overlay",
  },
  {
    href: "/batch",
    label: "Batch theo folder đánh số",
    description: "Ghép địa chỉ Excel và xuất ZIP",
  },
] as const;

export default function AppSidebar() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Chức năng chính"
      className="rounded-3xl border border-stone-200/80 bg-white p-3 shadow-[0_24px_60px_-38px_rgba(28,25,23,0.45)] sm:p-4"
    >
      <p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-stone-400">
        Chức năng
      </p>
      <ul className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible">
        {ITEMS.map((item) => {
          const isActive = pathname === item.href;

          return (
            <li key={item.href} className="shrink-0 lg:shrink">
              <Link
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`block rounded-2xl px-3 py-2.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:ring-offset-2 ${
                  isActive
                    ? "bg-stone-900 text-white"
                    : "text-stone-800 hover:bg-stone-100"
                }`}
              >
                <span className="block whitespace-nowrap text-sm font-semibold tracking-tight">
                  {item.label}
                </span>
                <span
                  className={`mt-0.5 hidden text-xs leading-5 lg:block ${
                    isActive ? "text-stone-300" : "text-stone-500"
                  }`}
                >
                  {item.description}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
