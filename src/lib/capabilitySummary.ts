/**
 * Pure Vietnamese capability copy for the landing page.
 *
 * This module contains static strings describing the capabilities of the
 * photo timestamp overlay baseline. All strings are in Vietnamese and
 * directly unit-testable without DOM APIs.
 *
 * Scope: multi-photo queue, numbered-folder batch support, browser-local
 * processing. No layout, no session, no backend behaviour.
 */

/** Hỗ trợ xử lý nhiều ảnh theo thứ tự trong hàng đợi. */
export const MULTI_PHOTO_QUEUE: string = "Xử lý nhiều ảnh theo thứ tự"

/** Hỗ trợ xử lý thư mục số (numbered folder) theo STT. */
export const NUMBERED_FOLDER_BATCH: string = "Xử lý thư mục số theo STT"

/** Toàn bộ xử lý xảy ra bên trong trình duyệt – riêng tư và an toàn. */
export const BROWSER_LOCAL: string = "Tất cả xử lý xảy ra bên trong trình duyệt"

/**
 * Trả về tổng hợp nội dung khả năng làm việc của baseline dưới dạng
 * chuỗi đa dòng phù hợp hiển thị trên trang landing page.
 */
export function getCapabilitySummary(): string {
  return [
    MULTI_PHOTO_QUEUE,
    NUMBERED_FOLDER_BATCH,
    BROWSER_LOCAL,
  ].join("\n")
}
