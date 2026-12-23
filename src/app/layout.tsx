import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Photo Timestamp Overlay",
  description:
    "Chèn thời gian và địa chỉ vào ảnh ngay trong trình duyệt, xem trước trực tiếp và tải về JPG chất lượng cao.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="vi">
      <body className="min-h-dvh bg-[#f4f1ea] font-sans text-stone-900 antialiased">
        {children}
      </body>
    </html>
  );
}
