# Photo Timestamp Overlay

Demo gọn nhẹ để chèn thời gian và 3 dòng địa chỉ vào ảnh, xem trước trực tiếp và tải về JPG chất lượng cao. Toàn bộ xử lý ảnh diễn ra trên trình duyệt bằng HTML5 Canvas; không có backend, API hay cơ sở dữ liệu.

## Chạy nhanh

```bash
npm install
npm run dev      # http://localhost:3000
npm run typecheck
npm test
npm run build
```

## Cấu trúc

```text
src/
├── app/
│   ├── globals.css          # Tailwind v4 + font hệ thống
│   ├── layout.tsx           # Metadata, <html lang="vi">
│   └── page.tsx             # Server Component: tiêu đề + <OverlayEditor />
├── components/
│   └── OverlayEditor.tsx    # Client Component: upload, form, preview, tải JPG
├── lib/
│   ├── overlayLayout.ts     # Pure logic: format, gom dòng, tính layout
│   ├── overlayLayout.test.ts
│   └── canvasRenderer.ts    # Browser-only: vẽ Canvas 2D + xuất JPEG
└── types/
    └── overlay.ts           # Types + DEFAULT_OVERLAY_CONFIG
```

## Luồng xử lý

1. `OverlayEditor` nhận 1 ảnh, thời gian (`datetime-local`) và 3 ô địa chỉ.
2. `buildOverlayLines()` chuẩn hóa thời gian thành `dd thg mm, yyyy HH:mm:ss` và trả về đúng 4 dòng theo thứ tự từ trên xuống: thời gian, số nhà + đường, xã/phường, thành phố.
3. `calculateOverlayLayout()` tính scale, `x`, `baselineY`, `textAlign: "right"` cho từng dòng.
4. `renderPhotoOverlay()` vẽ ảnh gốc ở đúng kích thước thực lên `<canvas>` rồi vẽ text theo layout.
5. `canvasToJpegBlob()` mã hóa `image/jpeg` chất lượng `0.95` để tải xuống.

Mỗi khi ảnh hoặc nội dung thay đổi, effect trong `OverlayEditor` vẽ lại canvas. Ảnh xem trước chỉ bị thu nhỏ bằng CSS; canvas và tệp xuất ra luôn giữ kích thước gốc.

## Quy ước layout

- Khung chuẩn: `960 × 1280`.
- `scale = naturalWidth / 960`; cỡ chữ, lề phải và bước dòng đều nhân theo `scale`.
- `x = naturalWidth - rightMargin * scale`; mọi dòng dùng `textAlign = "right"`.
- Thứ tự từ trên xuống: thời gian (dòng 1), số nhà + đường (dòng 2), xã/phường (dòng 3), thành phố (dòng 4).
- Dòng cuối (dòng 4 — thành phố) cách đáy `(1280 - lastBaselineY) * scale`. Các dòng phía trên đi lên theo `baselineStep * scale`.
  - Với ảnh đúng tỉ lệ 3:4, `baselineY` của dòng cuối đúng bằng `lastBaselineY * scale`.
  - Với ảnh tỉ lệ khác, cách neo theo đáy giữ overlay nằm trong ảnh thay vì trôi ra ngoài canvas.
- Mặc định: Roboto, 400, `#FFFFFF`, 40px, lề phải 8, baseline cuối 1270, bước 50. Không có stroke, shadow hay nền sau chữ.

## Phạm vi demo

- **Có (một ảnh / hàng đợi):** chọn, kéo thả hoặc dán ảnh, thêm nhiều ảnh vào hàng đợi (tối đa 20), 4 dòng nội dung, preview real-time, tải JPG và sao chép ảnh PNG.
- **Có (batch, TASK-002):** xử lý cây folder đánh số, đọc file Excel `.xlsx` để ghép địa chỉ theo STT, sinh thời gian theo khung giờ Việt Nam (bỏ Chủ nhật) với khoảng cách ngẫu nhiên có hạt giống xác định trong dải cấu hình (mặc định 1–2 phút trong folder, 20–30 phút giữa folder; mốc rơi ngoài khung giờ được dời tới đầu khung hợp lệ kế tiếp), đối chiếu/sửa trực tiếp và xuất ZIP tuần tự (tối đa 500 ảnh/batch).
- **Chưa có:** Google Drive, đọc EXIF, cấu hình style trên UI.

## Ghi chú

- Canvas yêu cầu font `Roboto` được cài trên máy để hiển thị đúng thiết kế; nếu thiếu, trình duyệt tự fallback sang `Arial, sans-serif`. Demo không tải font từ mạng.
- Unit test chỉ chạy trên logic thuần, môi trường Node, không cần DOM.
