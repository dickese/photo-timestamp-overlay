# Photo Timestamp Overlay

Ứng dụng chèn thời gian và 3 dòng địa chỉ vào ảnh, xem trước và tải về JPG. Trình duyệt kết xuất overlay bằng Canvas; API lưu metadata qua SQLite và tệp gốc qua Drive.

## Chạy nhanh

```bash
npm install
npm run dev      # http://localhost:3000
npm run typecheck
npm test
npm run build
```

Chạy bằng Node 24. Mặc định máy chủ dùng Google Drive, cần cấu hình OAuth cá nhân (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, refresh token mã hóa và `PHOTO_OVERLAY_ENCRYPTION_KEY`). `PHOTO_OVERLAY_DB_PATH` trỏ tới tệp SQLite cục bộ. Thiếu cấu hình Google, thao tác Drive trả lỗi thay vì lưu giả.

Khi kiểm thử cục bộ, đặt tường minh `PHOTO_OVERLAY_DRIVE_MODE=fake` và dùng SQLite tạm riêng. Drive giả chỉ giữ byte trong bộ nhớ tiến trình: không dùng cho dữ liệu thật, và không dùng lại tệp SQLite thử nghiệm sau khi khởi động lại máy chủ giả lập.

Khi có kho phiên cũ trong trình duyệt, đóng các tab chạy phiên bản cũ rồi chọn **Di chuyển và xác minh**. Chỉ khi máy chủ xác nhận metadata và các tệp đọc lại từ Drive khớp nguồn, ứng dụng mới xóa kho cũ và mở trình chỉnh sửa. Có thể thử lại nếu kết nối lỗi; không cần xóa thủ công dữ liệu cũ.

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
- **Có (composition):** tải/chọn ảnh gốc đã lưu, tạo/chọn địa chỉ, lưu metadata tự động, xem trước, tải JPG và sao chép PNG.
- **Chưa có:** đọc EXIF, cấu hình style nâng cao trên UI.

## Ghi chú

- Canvas yêu cầu font `Roboto` được cài trên máy để hiển thị đúng thiết kế; nếu thiếu, trình duyệt tự fallback sang `Arial, sans-serif`. Demo không tải font từ mạng.
- Unit test chạy trong Node, bao gồm SQLite tạm, Drive giả và dữ liệu IndexedDB cũ mô phỏng. Để chạy smoke test trên máy chủ dev dùng Drive giả, cấp `PLAYWRIGHT_CHROMIUM_EXECUTABLE` và chạy `node scripts/check-feat005.mjs http://localhost:3000` với DB kiểm thử trống.
