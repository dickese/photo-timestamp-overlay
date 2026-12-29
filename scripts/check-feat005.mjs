// Use only on a fresh test DB and a local server configured with fake Drive.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const base = new URL(process.argv[2] ?? "http://localhost:3000");
if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) throw new Error("Use a local dev server with a disposable DB.");
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true });
const temp = await mkdtemp(join(tmpdir(), "photo-feat005-browser-"));
const errors = [];
const context = await browser.newContext({ acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(30_000);

async function json(path) {
  const response = await context.request.get(new URL(path, base).href);
  assert.ok(response.ok(), `${path}: HTTP ${response.status()} ${await response.text()}`);
  return response.json();
}

async function waitSession(kind) {
  const response = await page.waitForResponse((event) => event.ok() && event.request().method() === "PATCH" &&
    new URL(event.url()).pathname.startsWith("/api/sessions/") && event.request().postDataJSON()?.imageCount === 1);
  const { session } = await response.json();
  assert.equal(session.kind, kind);
  assert.equal(session.imageCount, 1);
  return session;
}

try {
  assert.equal((await page.goto(base.href))?.status(), 200);
  const compositionUI = page.getByRole("region", { name: "Composition", exact: true });
  await compositionUI.waitFor();
  assert.equal((await json("/api/compositions")).items.length, 0);
  assert.equal((await json("/api/sessions")).items.length, 0);
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 1280;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#223344";
    ctx.fillRect(0, 0, 960, 1280);
    return canvas.toDataURL("image/png");
  });
  const png = Buffer.from(dataUrl.split(",")[1], "base64");
  const image = { name: "reference.png", mimeType: "image/png", buffer: png };
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).length), 0);

  await compositionUI.getByLabel("Tệp ảnh gốc").setInputFiles(image);
  await compositionUI.getByRole("button", { name: "Tải ảnh lên", exact: true }).click();
  await compositionUI.getByText("Đã chọn ảnh gốc.", { exact: true }).waitFor();
  const testPhoto = (await json("/api/photos")).items[0];
  await compositionUI.getByRole("button", { name: "Tải ảnh lên", exact: true }).click();
  await compositionUI.getByText("Đã chọn ảnh gốc.", { exact: true }).waitFor();
  assert.deepEqual((await json("/api/photos")).items.map((photo) => photo.driveFileId), [testPhoto.driveFileId]);
  await compositionUI.getByText("Thêm địa chỉ", { exact: true }).click();
  await compositionUI.getByLabel("Số nhà, đường").fill("10 Đường A");
  await compositionUI.getByLabel("Phường / xã").fill("Phường B");
  await compositionUI.getByLabel("Tỉnh / thành phố").fill("Hà Nội");
  await compositionUI.getByRole("button", { name: "Lưu địa chỉ", exact: true }).click();
  await compositionUI.getByText("Đã lưu và áp dụng địa chỉ.", { exact: true }).waitFor();
  const timestamp = compositionUI.getByLabel("Thời gian overlay");
  await timestamp.fill("2026-12-20T09:00:00");
  await compositionUI.getByRole("button", { name: "Tạo composition", exact: true }).click();
  const saved = compositionUI.getByText("Đã lưu composition", { exact: true });
  await saved.waitFor();
  const initial = (await json("/api/compositions")).items[0];
  const canvas = compositionUI.getByLabel("Xem trước composition", { exact: true });
  await canvas.waitFor();
  await page.waitForFunction(() => document.querySelector('canvas[aria-label="Xem trước composition"]')?.width === 960);
  const before = await canvas.evaluate((element) => element.toDataURL());
  await timestamp.fill("2026-12-20T10:30:00");
  await page.waitForFunction((prior) => document.querySelector('canvas[aria-label="Xem trước composition"]')?.toDataURL() !== prior, before);
  await saved.waitFor();
  const after = (await json(`/api/compositions/${initial.id}`)).composition;
  assert.match(after.overlayTimestamp, /^2026-12-20T10:30/);
  assert.equal(after.photoId, initial.photoId);
  const original = await context.request.get(new URL(`/api/photos/${initial.photoId}/content`, base).href);
  assert.ok(original.ok());
  assert.deepEqual(await original.body(), png);

  const downloadEvent = page.waitForEvent("download");
  await compositionUI.getByRole("button", { name: "Tải JPG composition" }).click();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /\.jpg$/);
  assert.deepEqual((await readFile(await download.path())).subarray(0, 3), Buffer.from([0xff, 0xd8, 0xff]));
  await compositionUI.getByRole("button", { name: "Sao chép composition" }).click();
  await compositionUI.getByText("Đã sao chép ảnh PNG.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(async () => (await navigator.clipboard.read())[0].types.includes("image/png")), true);

  const compositionGlob = `**/api/compositions/${initial.id}`;
  await page.route(compositionGlob, (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 500, json: { error: { code: "db_error", message: "Smoke test: save rejected" } } }) : route.continue());
  await timestamp.fill("2026-12-20T11:45:00");
  await compositionUI.getByRole("alert").filter({ hasText: "[db_error]" }).waitFor();
  assert.equal(await saved.isVisible(), false);
  assert.match(await timestamp.inputValue(), /^2026-12-20T11:45/);
  assert.equal((await json(`/api/compositions/${initial.id}`)).composition.overlayTimestamp, after.overlayTimestamp);
  await page.unroute(compositionGlob);
  await compositionUI.getByRole("button", { name: "Thử lưu lại" }).click();
  await saved.waitFor();
  assert.match((await json(`/api/compositions/${initial.id}`)).composition.overlayTimestamp, /^2026-12-20T11:45/);

  const queueSaved = waitSession("queue");
  await page.locator("#photo-upload").setInputFiles(image);
  const queue = await queueSaved;
  const queueEdits = (await json(`/api/sessions/${queue.id}/edits`)).items;
  assert.equal(queueEdits.length, 1);
  const queueAsset = await context.request.get(new URL(`/api/sessions/assets/${queueEdits[0].assetId}/content`, base).href);
  assert.ok(queueAsset.ok());
  assert.deepEqual(await queueAsset.body(), png);
  const batchDir = join(temp, "batch");
  await mkdir(join(batchDir, "1"), { recursive: true });
  await writeFile(join(batchDir, "1", image.name), png);
  const batchSaved = waitSession("batch");
  await page.locator("#batch-folder-input").setInputFiles(batchDir);
  const batch = await batchSaved;
  assert.equal((await json(`/api/sessions/${batch.id}/folders`)).items.length, 1);

  await page.reload();
  await compositionUI.getByLabel("Composition đã lưu").selectOption(initial.id);
  await compositionUI.getByRole("button", { name: "Mở", exact: true }).click();
  await saved.waitFor();
  assert.match(await timestamp.inputValue(), /^2026-12-20T11:45/);
  await page.getByRole("button", { name: `Mở phiên ${queue.name}`, exact: true }).click();
  await page.getByText("960 × 1280 px", { exact: true }).waitFor();

  await page.evaluate(async (originalUrl) => {
    const blob = await (await fetch(originalUrl)).blob();
    await new Promise((resolve, reject) => {
      const req = indexedDB.open("photo-overlay-sessions", 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        const date = "2026-12-20T00:00:00.000Z";
        db.createObjectStore("sessions", { keyPath: "id" }).put({ id: "legacy-smoke", name: "Legacy smoke", kind: "queue", createdAt: date, updatedAt: date, imageCount: 1 });
        db.createObjectStore("assets", { keyPath: "assetId" }).put({ assetId: "legacy-image", kind: "image", blob,
          fileName: "legacy.png", mimeType: blob.type, size: blob.size, width: 960, height: 1280, createdAt: date });
        db.createObjectStore("edits", { keyPath: ["sessionId", "assetId"] }).put({ sessionId: "legacy-smoke", assetId: "legacy-image", order: 0,
          folderNumber: null, timestampValue: "2026-12-20T09:00:00", addressLines: ["10 A", "B", "C"] });
        db.createObjectStore("folders", { keyPath: ["sessionId", "folderNumber"] });
      };
      req.onsuccess = () => { req.result.close(); resolve(); };
      req.onerror = () => reject(req.error);
    });
  }, dataUrl);
  await page.reload();
  const migration = page.getByRole("region", { name: "Di chuyển phiên cũ", exact: true });
  const migrationGlob = "**/api/migration/import";
  let firstImportStatus;
  await page.route(migrationGlob, async (route) => {
    const response = await route.fetch();
    firstImportStatus = response.status();
    await route.fulfill({ status: 422, json: { error: { code: "migration_verification_failed", message: "Smoke test: verification response rejected" } } });
  });
  await migration.getByRole("button", { name: "Di chuyển và xác minh" }).click();
  await migration.getByRole("alert").filter({ hasText: "[migration_verification_failed]" }).waitFor();
  assert.equal(firstImportStatus, 200);
  assert.equal(await compositionUI.isVisible(), false);
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "photo-overlay-sessions")), true);
  await page.unroute(migrationGlob);
  const migrated = page.waitForResponse((response) => response.url().endsWith("/api/migration/import"));
  await migration.getByRole("button", { name: "Thử di chuyển lại" }).click();
  const { summary, verification } = await (await migrated).json();
  assert.equal(verification?.cutoverReady, true);
  assert.equal(summary.assetsSkippedAlreadyUploaded, 1);
  assert.equal(summary.assetsUploaded, 0);
  await compositionUI.waitFor();
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "photo-overlay-sessions")), false);
  assert.equal((await json("/api/sessions/legacy-smoke/edits")).items[0].timestampValue, "2026-12-20T09:00:00");
  assert.deepEqual(errors, []);
  console.log("PASS: composition upload/idempotency, address, preview/PATCH, download/copy, failure/retry, reopen; queue + batch persistence; migration failure retention, resume and verified cutover.");
} finally {
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
