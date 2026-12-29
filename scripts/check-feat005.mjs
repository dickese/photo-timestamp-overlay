// Use only on a fresh test DB and a local server configured with fake Drive.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";

const base = new URL(process.argv[2] ?? "http://localhost:3000");
if (!["http:", "https:"].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) throw new Error("Use a local dev server with a disposable DB.");
const configuredDb = process.env.PHOTO_OVERLAY_SMOKE_DB_PATH;
if (!configuredDb || configuredDb !== process.env.PHOTO_OVERLAY_DB_PATH || process.env.PHOTO_OVERLAY_DRIVE_MODE !== "fake") {
  throw new Error("Use a fresh disposable DB: set PHOTO_OVERLAY_SMOKE_DB_PATH and PHOTO_OVERLAY_DB_PATH to its path, and use fake Drive.");
}
const dbPath = await realpath(configuredDb);
const tempRelative = relative(await realpath(tmpdir()), dbPath);
assert.ok(tempRelative && !isAbsolute(tempRelative) && tempRelative !== ".." && !tempRelative.startsWith(`..${sep}`) &&
  (await stat(dbPath)).isFile(), "Create a fresh zero-byte file under the OS temporary directory first");

async function assertFreshDb() {
  assert.equal((await stat(dbPath)).size, 0, "The smoke DB must be a fresh zero-byte file");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = await lstat(dbPath + suffix).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    assert.equal(sidecar, undefined, `The smoke DB already has a ${suffix} sidecar`);
  }
}
await assertFreshDb();
const token = process.env.PHOTO_OVERLAY_ACCESS_TOKEN;
const auth = token ? { Authorization: `Bearer ${token}` } : {};
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true });
const temp = await mkdtemp(join(tmpdir(), "photo-feat005-browser-"));
const errors = [];
const context = await browser.newContext({ acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(30_000);
let db;
let installedTrigger;

function installFault(table, when) {
  assert.equal(installedTrigger, undefined);
  const name = `feat005_smoke_fault_${randomBytes(10).toString("hex")}`;
  // Real backend fault on a disposable DB. No interception of HTTP responses or server-only test API.
  db.exec(`CREATE TRIGGER ${name} BEFORE UPDATE ON ${table} WHEN ${when}
    BEGIN SELECT RAISE(ABORT, 'FEAT-005 smoke injected SQLite write failure'); END;`);
  installedTrigger = name;
}

function removeFault() {
  if (installedTrigger) {
    db.exec(`DROP TRIGGER ${installedTrigger}`);
    installedTrigger = undefined;
  }
}

function get(path, headers = auth) {
  return context.request.get(new URL(path, base).href, { headers, maxRedirects: 0 });
}

async function json(path) {
  const response = await get(path);
  assert.ok(response.ok(), `${path}: HTTP ${response.status()} ${await response.text()}`);
  return response.json();
}

async function writeJson(path, method, data) {
  const response = await context.request.fetch(new URL(path, base).href, { method, data, headers: auth, maxRedirects: 0 });
  assert.ok(response.ok(), `${path}: HTTP ${response.status()} ${await response.text()}`);
  return response.json();
}

async function unlockNewTab(tab) {
  tab.on("pageerror", (error) => errors.push(error.message));
  if (token) {
    const input = tab.locator("#owner-access-token");
    await input.fill(token);
    await input.press("Enter");
  }
}

async function assertOriginalPreview(tab, image, expected) {
  await image.scrollIntoViewIfNeeded();
  await image.waitFor();
  const src = await image.getAttribute("src");
  assert.ok(src?.startsWith("blob:"), "Original preview must not point directly at a protected API");
  const bytes = await tab.evaluate(async (url) => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), src);
  assert.deepEqual(Buffer.from(bytes), expected, "The rendered preview must use the unchanged original bytes");
}

async function waitSession(kind, count = 1) {
  const response = await page.waitForResponse((event) => event.ok() && event.request().method() === "PATCH" &&
    new URL(event.url()).pathname.startsWith("/api/sessions/") && event.request().postDataJSON()?.imageCount === count);
  const { session } = await response.json();
  assert.equal(session.kind, kind);
  assert.equal(session.imageCount, count);
  return session;
}

try {
  const proof = createHash("sha256").update(dbPath).digest("hex");
  if (token) {
    const denied = await get("/api/config", { "X-Photo-Overlay-Smoke-Target": proof });
    assert.equal(denied.status(), 401);
    assert.equal((await denied.json()).error.code, "auth_required");
    await assertFreshDb();
  }
  const wrongTarget = createHash("sha256").update(`${dbPath}-not-the-server-db`).digest("hex");
  const mismatch = await get("/api/config", { ...auth, "X-Photo-Overlay-Smoke-Target": wrongTarget });
  assert.ok(mismatch.ok());
  assert.notEqual((await mismatch.json()).smokeTargetConfirmed, true);
  await assertFreshDb();
  const preflight = await get("/api/config", { ...auth, "X-Photo-Overlay-Smoke-Target": proof });
  assert.ok(preflight.ok(), `Smoke preflight failed: HTTP ${preflight.status()}`);
  const config = await preflight.json();
  assert.equal(config.smokeTargetConfirmed, true, "The server did not confirm fake Drive and this exact disposable DB");
  assert.equal(config.authRequired, Boolean(token));
  await assertFreshDb();
  db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  assert.equal((await page.goto(base.href))?.status(), 200);
  assert.equal((await json("/api/config")).authRequired, Boolean(token));
  if (token) {
    const accessInput = page.locator("#owner-access-token");
    await accessInput.fill("invalid-smoke-token");
    await accessInput.press("Enter");
    await page.getByRole("alert").filter({ hasText: "Mã truy cập không đúng" }).waitFor();
    await accessInput.fill(token);
    await accessInput.press("Enter");
  }
  const compositionUI = page.getByRole("region", { name: "Composition", exact: true });
  await compositionUI.waitFor();
  assert.equal((await json("/api/compositions")).items.length, 0);
  assert.equal((await json("/api/sessions")).items.length, 0);
  assert.equal((await json("/api/photos")).items.length, 0);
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
  assert.match(testPhoto.driveFileId, /^fake-drive-/);
  assert.equal(db.prepare("SELECT drive_file_id FROM original_photos WHERE id = ?").get(testPhoto.id)?.drive_file_id, testPhoto.driveFileId,
    "The smoke DB must be the same file the server uses");
  await page.reload();
  await compositionUI.getByLabel("Tệp ảnh gốc").setInputFiles({ ...image, name: "reselected.png" });
  const secondUpload = page.waitForResponse((response) => response.url().endsWith("/api/photos") && response.request().method() === "POST");
  await compositionUI.getByRole("button", { name: "Tải ảnh lên", exact: true }).click();
  await compositionUI.getByText("Đã chọn ảnh gốc.", { exact: true }).waitFor();
  assert.equal((await (await secondUpload).json()).uploaded, false);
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
  const original = await get(`/api/photos/${initial.photoId}/content`);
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

  installFault("compositions", "1 = 1");
  const failedPatch = page.waitForResponse((response) => response.url().endsWith(`/api/compositions/${initial.id}`) && response.request().method() === "PATCH");
  await timestamp.fill("2026-12-20T11:45:00");
  await compositionUI.getByRole("alert").filter({ hasText: "[db_error]" }).waitFor();
  assert.equal((await failedPatch).status(), 500);
  assert.equal(await saved.isVisible(), false);
  assert.match(await timestamp.inputValue(), /^2026-12-20T11:45/);
  assert.equal((await json(`/api/compositions/${initial.id}`)).composition.overlayTimestamp, after.overlayTimestamp);
  removeFault();
  await compositionUI.getByRole("button", { name: "Thử lưu lại" }).click();
  await saved.waitFor();
  assert.match((await json(`/api/compositions/${initial.id}`)).composition.overlayTimestamp, /^2026-12-20T11:45/);

  installFault("asset_mappings", "NEW.upload_state = 'completed'");
  const queueFailed = page.waitForResponse((response) => response.url().endsWith("/content") && response.request().method() === "PUT");
  await page.locator("#photo-upload").setInputFiles(image);
  const failedQueueResponse = await queueFailed;
  assert.ok(failedQueueResponse.status() >= 500);
  const failedQueueAssetPath = new URL(failedQueueResponse.url()).pathname;
  const queueRetry = page.getByRole("button", { name: "Thử lưu lại vào máy chủ" }).first();
  await queueRetry.waitFor();
  removeFault();
  const queueSaved = waitSession("queue");
  const retriedQueueAsset = page.waitForResponse((response) => new URL(response.url()).pathname === failedQueueAssetPath && response.request().method() === "PUT");
  await queueRetry.click();
  assert.ok((await retriedQueueAsset).ok());
  const queue = await queueSaved;
  const queueEdits = (await json(`/api/sessions/${queue.id}/edits`)).items;
  assert.equal(queueEdits.length, 1);
  const queueAssetPath = `/api/sessions/assets/${queueEdits[0].assetId}/content`;
  const queueAsset = await get(queueAssetPath);
  assert.ok(queueAsset.ok());
  assert.deepEqual(await queueAsset.body(), png);
  if (token) {
    for (const path of ["/api/config", "/api/photos", "/api/sessions", `/api/photos/${initial.photoId}/content`, queueAssetPath]) {
      for (const headers of [{}, { Authorization: "Bearer invalid-smoke-token" }]) {
        const denied = await get(path, headers);
        assert.equal(denied.status(), 401, path);
        const body = await denied.json();
        assert.deepEqual(Object.keys(body), ["error"]);
        assert.equal(body.error.code, "auth_required");
        assert.equal(denied.headers()["x-asset-metadata"], undefined);
      }
    }
  }
  // Pause only the new edit PUT. Remove while its response is pending, then
  // let the real server commit the PUT and require a following DELETE.
  const queueEditEndpoint = new URL(`/api/sessions/${queue.id}/edits`, base).href;
  const releaseEdit = Promise.withResolvers();
  const holdQueueEdit = async (route) => {
    if (route.request().method() === "PUT") await releaseEdit.promise;
    await route.continue();
  };
  await page.route(queueEditEndpoint, holdQueueEdit);
  const removedName = "removed-during-save.png";
  const editStarted = page.waitForRequest((req) => req.url() === queueEditEndpoint && req.method() === "PUT");
  await page.locator("#photo-upload").setInputFiles({ ...image, name: removedName });
  const removeDuringSave = page.getByRole("button", { name: `Xóa ảnh ${removedName} khỏi hàng đợi`, exact: true });
  try {
    await removeDuringSave.waitFor();
    const removedAssetId = (await editStarted).postDataJSON().assetId;
    await removeDuringSave.click();
    await removeDuringSave.waitFor({ state: "detached" });
    const completedPut = page.waitForResponse((res) => res.url() === queueEditEndpoint && res.request().method() === "PUT");
    const deletion = page.waitForResponse((res) => res.url() === `${queueEditEndpoint}/${removedAssetId}` && res.request().method() === "DELETE");
    releaseEdit.resolve();
    assert.equal((await completedPut).status(), 204);
    assert.ok((await deletion).ok());
    assert.deepEqual((await json(`/api/sessions/${queue.id}/edits`)).items.map((edit) => edit.assetId), [queueEdits[0].assetId]);
    assert.equal((await get(`/api/sessions/assets/${removedAssetId}/content`)).status(), 404);
  } finally {
    releaseEdit.resolve();
    await page.unroute(queueEditEndpoint, holdQueueEdit);
  }
  await page.reload();
  await page.getByRole("button", { name: `Mở phiên ${queue.name}`, exact: true }).click();
  await page.getByText("Hàng đợi (1/20)", { exact: true }).waitFor();
  assert.equal(await removeDuringSave.count(), 0);

  const cappedQueue = waitSession("queue", 20);
  await page.locator("#photo-upload").setInputFiles(Array.from({ length: 20 }, (_, index) => ({ ...image, name: `queue-${index + 2}.png` })));
  await page.getByText("Hàng đợi (20/20)", { exact: true }).waitFor();
  await page.getByText(/không thêm: queue-21\.png/).waitFor();
  assert.equal((await cappedQueue).id, queue.id);
  assert.equal((await json(`/api/sessions/${queue.id}/edits`)).items.length, 20);
  assert.equal(db.prepare(`SELECT COUNT(DISTINCT a.drive_file_id) AS count FROM edits e
    JOIN asset_mappings a ON e.asset_id = a.asset_id WHERE e.session_id = ?`).get(queue.id).count, 1);
  const batchDir = join(temp, "batch");
  await mkdir(join(batchDir, "1"), { recursive: true });
  const batchDataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 960; canvas.height = 1280;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#442233"; ctx.fillRect(0, 0, 960, 1280);
    return canvas.toDataURL("image/png");
  });
  await writeFile(join(batchDir, "1", image.name), Buffer.from(batchDataUrl.split(",")[1], "base64"));
  installFault("asset_mappings", "NEW.upload_state = 'completed'");
  const batchFailed = page.waitForResponse((response) => response.url().endsWith("/content") && response.request().method() === "PUT");
  await page.locator("#batch-folder-input").setInputFiles(batchDir);
  const failedBatchResponse = await batchFailed;
  assert.ok(failedBatchResponse.status() >= 500);
  const batchRetry = page.getByRole("button", { name: "Thử lưu lại vào máy chủ" }).last();
  await batchRetry.waitFor();
  removeFault();
  const batchSaved = waitSession("batch");
  const retriedBatchAsset = page.waitForResponse((response) => response.url() === failedBatchResponse.url() && response.request().method() === "PUT");
  await batchRetry.click();
  assert.ok((await retriedBatchAsset).ok());
  const batch = await batchSaved;
  assert.equal((await json(`/api/sessions/${batch.id}/folders`)).items.length, 1);

  await page.reload();
  await compositionUI.getByLabel("Composition đã lưu").selectOption(initial.id);
  await compositionUI.getByRole("button", { name: "Mở", exact: true }).click();
  await saved.waitFor();
  assert.match(await timestamp.inputValue(), /^2026-12-20T11:45/);
  await page.getByRole("button", { name: `Mở phiên ${queue.name}`, exact: true }).click();
  await page.getByText("960 × 1280 px", { exact: true }).waitFor();
  await page.getByRole("button", { name: `Mở phiên ${batch.name}`, exact: true }).click();
  const restoredBatchImages = page.getByRole("list", { name: "Ảnh trong folder 1", exact: true });
  await restoredBatchImages.getByTitle(image.name, { exact: true }).waitFor();
  assert.equal(await restoredBatchImages.getByRole("listitem").count(), 1);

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
  installFault("asset_mappings", "NEW.asset_id = 'legacy-image' AND NEW.upload_state = 'completed'");
  const failedImport = page.waitForResponse((response) => response.url().endsWith("/api/migration/import") && response.request().method() === "POST");
  await migration.getByRole("button", { name: "Di chuyển và xác minh" }).click();
  await migration.getByRole("alert").waitFor();
  const failedImportResponse = await failedImport;
  assert.ok(failedImportResponse.status() >= 500);
  assert.equal(await compositionUI.isVisible(), false);
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "photo-overlay-sessions")), true);
  removeFault();
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("photo-overlay-sessions");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("sessions", "readwrite");
      const sessions = tx.objectStore("sessions");
      const session = sessions.get("legacy-smoke");
      session.onsuccess = () => sessions.put({ ...session.result, name: "Legacy smoke after retry" });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
  const isMigrationRequest = (response) => response.url().endsWith("/api/migration/import") && response.request().method() === "POST";
  const isFinalize = (response) => isMigrationRequest(response) && response.request().headers()["content-type"]?.startsWith("application/json");
  const migrationEndpoint = new URL("/api/migration/import", base).href;
  let targetEditStatus;
  const mutateBeforeFinalize = async (route) => {
    if (route.request().headers()["content-type"]?.startsWith("application/json")) {
      const response = await context.request.delete(new URL("/api/sessions/legacy-smoke", base).href, { headers: auth, maxRedirects: 0 });
      targetEditStatus = response.status();
    }
    await route.continue();
  };
  await page.route(migrationEndpoint, mutateBeforeFinalize);
  const migrated = page.waitForResponse((response) => isMigrationRequest(response) &&
    response.request().headers()["content-type"]?.startsWith("multipart/form-data"));
  const rejectedFinalize = page.waitForResponse(isFinalize);
  await migration.getByRole("button", { name: "Thử di chuyển lại" }).click();
  const { summary, verification } = await (await migrated).json();
  assert.equal(verification?.cutoverReady, true);
  assert.equal(summary.assetsSkippedAlreadyUploaded, 1);
  assert.equal(summary.assetsUploaded, 0);
  assert.equal((await rejectedFinalize).status(), 409);
  assert.equal(targetEditStatus, 204);
  await migration.getByRole("alert").filter({ hasText: "[conflict]" }).waitFor();
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "photo-overlay-sessions")), true);
  await page.unroute(migrationEndpoint, mutateBeforeFinalize);
  const finalized = page.waitForResponse(isFinalize);
  await migration.getByRole("button", { name: "Thử di chuyển lại" }).click();
  assert.equal((await (await finalized).json()).finalized, true);
  await compositionUI.waitFor();
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "photo-overlay-sessions")), false);
  assert.equal((await json("/api/sessions/legacy-smoke")).session.name, "Legacy smoke after retry");
  assert.equal((await json("/api/sessions/legacy-smoke/edits")).items[0].timestampValue, "2026-12-20T09:00:00");

  const sourcePath = `/api/compositions/${initial.id}`;
  const { composition: standardSource } = await json(sourcePath);
  const { composition: source } = await writeJson(sourcePath, "PATCH", {
    overlayConfig: { ...standardSource.overlayConfig, rightMargin: standardSource.overlayConfig.rightMargin + 12 },
  });
  const addressPath = `/api/addresses/${source.addressId}`;
  const { address } = await json(addressPath);
  const seeded = [source];
  for (const [index, day] of [11, 15, 18, 19, 19, 21, 22].entries()) {
    const { composition } = await writeJson("/api/compositions", "POST", {
      id: `feat005-browser-page-${index}`, photoId: source.photoId, addressId: address.id,
      overlayTimestamp: `2026-12-${day}T06:00:00`,
    });
    seeded.push(composition);
  }
  const expectedPaths = seeded.sort((a, b) => (b.overlayTimestamp.localeCompare(a.overlayTimestamp) || b.id.localeCompare(a.id)))
    .map(({ id }) => `/compositions/${id}`);
  const actualPaths = (scope) => scope.getByRole("link", { name: "Chi tiết composition (tab mới)", exact: true })
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));

  const editor = await context.newPage();
  const editorPanel = editor.getByRole("region", { name: "Composition", exact: true });
  const deepLink = (id) => new URL(`/?${new URLSearchParams({ composition: id })}`, base).href;
  const missingId = "feat005-missing-composition";
  const detailRequests = [];
  editor.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname.startsWith("/api/compositions/")) {
      detailRequests.push(new URL(request.url()).pathname);
    }
  });
  const editorComposition = editorPanel.getByLabel("Composition đã lưu");
  const editorPhoto = editorPanel.getByLabel("Ảnh gốc đã lưu");
  const editorAddress = editorPanel.getByLabel("Địa chỉ đã lưu");
  async function assertEditorCatalog() {
    for (const [select, id] of [[editorComposition, source.id], [editorPhoto, source.photoId], [editorAddress, source.addressId]]) {
      await select.locator(`option[value="${id}"]`).waitFor({ state: "attached" });
      assert.equal(await select.isEnabled(), true);
    }
  }
  await editor.goto(base.href);
  await unlockNewTab(editor);
  await assertEditorCatalog();
  assert.equal(await editorComposition.inputValue(), "");
  assert.equal(await editorPanel.getByRole("alert").count(), 0);
  assert.deepEqual(detailRequests, []);
  console.log("PASS: editor without ?composition shows all catalogs and does not request a detail.");

  const missingResponse = editor.waitForResponse((response) => new URL(response.url()).pathname === `/api/compositions/${missingId}`);
  await editor.goto(deepLink(missingId));
  assert.equal((await missingResponse).status(), 404);
  const missingAlert = editorPanel.getByRole("alert").filter({ hasText: "Không tìm thấy composition đã chọn" });
  await missingAlert.waitFor();
  await assertEditorCatalog();
  assert.equal(await editorPanel.getByRole("button", { name: "Thử lại", exact: true }).count(), 0);
  await missingAlert.getByRole("button", { name: "Bỏ qua liên kết", exact: true }).click();
  await editor.waitForURL((url) => !url.searchParams.has("composition"));
  await missingAlert.waitFor({ state: "detached" });
  await editorComposition.selectOption(source.id);
  await editorPanel.getByRole("button", { name: "Mở", exact: true }).click();
  await editorPanel.getByText("Đã lưu composition", { exact: true }).waitFor();
  assert.deepEqual(detailRequests, [`/api/compositions/${missingId}`, sourcePath]);
  console.log("PASS: missing ?composition returns 404, keeps all catalogs usable, can be dismissed without retrying the bad ID, and allows opening another composition.");

  // Inject one list-only fault: the valid target still opens and the catalog can be retried independently.
  await editor.route(new URL("/api/addresses", base).href, (route) => route.fulfill({ status: 503,
    json: { error: { code: "transient_network", message: "Smoke catalog fault" } } }), { times: 1 });
  await editor.goto(deepLink(source.id));
  const catalogAlert = editorPanel.getByRole("alert").filter({ hasText: "Đọc danh sách: [transient_network]" });
  await catalogAlert.waitFor();
  await editorPanel.getByText("Đã lưu composition", { exact: true }).waitFor();
  assert.equal(await editorComposition.inputValue(), source.id);
  assert.equal(await editorAddress.inputValue(), source.addressId);
  assert.equal(await editorPanel.getByLabel("Thời gian overlay").inputValue(), source.overlayTimestamp.replace(/:00$/, ""));
  await catalogAlert.getByRole("button", { name: "Thử lại", exact: true }).click();
  await assertEditorCatalog();
  assert.equal(await catalogAlert.count(), 0);
  assert.equal(await editorPhoto.inputValue(), source.photoId);
  assert.deepEqual(detailRequests, [`/api/compositions/${missingId}`, sourcePath, sourcePath]);
  console.log("PASS: valid ?composition opens the target despite a transient catalog error; catalog retry restores all options without reloading the target.");

  await editor.route(new URL(addressPath, base).href, (route) => route.fulfill({ status: 404,
    json: { error: { code: "not_found", message: "Smoke related address fault" } } }), { times: 1 });
  await editor.goto(deepLink(source.id));
  await editorPanel.getByRole("alert").filter({ hasText: "Mở composition: [not_found] Smoke related address fault" }).waitFor();
  await assertEditorCatalog();
  assert.equal(await missingAlert.count(), 0);
  console.log("PASS: valid ?composition with a missing related address preserves the specific API error and keeps catalogs usable.");

  await editor.route(new URL(`/api/photos/${source.photoId}/content`, base).href, (route) => route.fulfill({ status: 404,
    json: { error: { code: "remote_file_missing", message: "Smoke related photo fault" } } }), { times: 1 });
  await editor.goto(deepLink(source.id));
  await editorPanel.getByText("Đã lưu composition", { exact: true }).waitFor();
  const photoAlert = editorPanel.getByRole("alert").filter({ hasText: "Tải ảnh gốc: [remote_file_missing] Smoke related photo fault" });
  await photoAlert.getByRole("button", { name: "Thử tải lại ảnh", exact: true }).click();
  await editorPanel.getByLabel("Xem trước composition", { exact: true }).waitFor();
  await editor.close();
  console.log("PASS: valid ?composition with unavailable original bytes preserves the photo error code and supports preview retry.");

  const search = page.getByRole("region", { name: "Tìm địa chỉ đã lưu", exact: true });
  const queueTime = page.locator("#overlay-timestamp");
  // Observe actual draw calls in the queue editor (which has no settings inputs).
  // Compare the four slots' position, alignment, font and color without comparing their text.
  const queuePreview = page.getByLabel("Ảnh xem trước với lớp thời gian và địa chỉ", { exact: true });
  await page.evaluate(() => {
    const { fillText } = CanvasRenderingContext2D.prototype;
    window.smokeOverlayDraws = [];
    window.restoreSmokeOverlayDraws = () => {
      CanvasRenderingContext2D.prototype.fillText = fillText;
      delete window.smokeOverlayDraws;
      delete window.restoreSmokeOverlayDraws;
    };
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
      if (this.canvas.getAttribute("aria-label") === "Ảnh xem trước với lớp thời gian và địa chỉ") {
        window.smokeOverlayDraws.push({ text, x, y, font: this.font, color: this.fillStyle,
          align: this.textAlign, baseline: this.textBaseline });
      }
      return fillText.call(this, text, x, y, ...rest);
    };
  });
  await page.getByRole("button", { name: "Mở phiên Legacy smoke after retry", exact: true }).click();
  await queuePreview.waitFor();
  const overlayDraws = async (lines) => {
    const frame = await page.waitForFunction((expected) => {
      const draws = window.smokeOverlayDraws.slice(-4);
      return draws.length === 4 && expected.every((line, i) => draws[i + 1].text === line) && draws;
    }, lines);
    return frame.jsonValue();
  };
  const drawBefore = await overlayDraws(["10 A", "B", "C"]);
  const queueTimeBefore = await queueTime.inputValue();
  await search.getByRole("searchbox", { name: "Từ khóa địa chỉ", exact: true }).fill("PHƯỜNG B");
  await search.getByRole("button", { name: "Tìm địa chỉ", exact: true }).click();
  const { address: addressBeforeSelection } = await json(addressPath);
  await search.getByRole("button", { name: [address.streetLine, address.wardName, address.provinceName].join(" · "), exact: true }).click();
  await search.getByRole("region", { name: "Address information", exact: true }).waitFor();
  const fields = await page.locator("textarea[id^=overlay-address-]").evaluateAll((elements) => elements.map((input) => input.value));
  assert.deepEqual(fields, [address.streetLine, address.wardName, address.provinceName]);
  assert.equal(await queueTime.inputValue(), queueTimeBefore);
  const drawAfter = await overlayDraws(fields);
  await page.evaluate(() => window.restoreSmokeOverlayDraws());
  assert.equal(drawAfter[0].text, drawBefore[0].text);
  const settings = (draws) => draws.map(({ x, y, font, color, align, baseline }) => ({ x, y, font, color, align, baseline }));
  assert.deepEqual(settings(drawAfter), settings(drawBefore), "Selecting an address must preserve the editor's four-line template/settings");
  assert.deepEqual((await json(addressPath)).address, addressBeforeSelection, "Selecting an address must not mutate SavedAddress");
  console.log("PASS: TASK-015 AC-002 copies exactly three lines; editor timestamp, rendered template/settings and SavedAddress API record are unchanged at selection.");
  const recent = search.getByRole("region", { name: "Recent compositions", exact: true });
  const recentLinks = recent.getByRole("link", { name: "Chi tiết composition (tab mới)", exact: true });
  await recentLinks.last().waitFor();
  assert.deepEqual(await actualPaths(recent), expectedPaths.slice(0, 3));
  assert.equal(await recentLinks.first().getAttribute("target"), "_blank");
  await recent.getByRole("listitem").first().scrollIntoViewIfNeeded();
  await assertOriginalPreview(page, recent.getByRole("img", { name: "Ảnh gốc không overlay" }).first(), png);

  const viewMore = recent.getByRole("link", { name: "View more (tab mới)", exact: true });
  assert.equal(await viewMore.getAttribute("target"), "_blank");
  const [allPage] = await Promise.all([context.waitForEvent("page"), viewMore.click()]);
  await unlockNewTab(allPage);
  const detailLink = allPage.locator(`a[href='/compositions/${source.id}']`);
  await detailLink.waitFor();
  assert.deepEqual(await actualPaths(allPage), expectedPaths.slice(0, 6));
  assert.equal(await detailLink.getAttribute("target"), "_blank");
  assert.equal(await detailLink.getAttribute("rel"), "noopener");
  await allPage.getByRole("listitem").first().scrollIntoViewIfNeeded();
  await assertOriginalPreview(allPage, allPage.getByRole("img", { name: "Ảnh gốc không overlay" }).first(), png);
  const [detail] = await Promise.all([context.waitForEvent("page"), detailLink.click()]);
  await unlockNewTab(detail);
  const reuse = detail.getByRole("button", { name: "Tạo composition mới từ ảnh và địa chỉ này", exact: true });
  await reuse.waitFor();
  assert.equal(new URL(detail.url()).pathname, `/compositions/${source.id}`);
  assert.equal(await detail.evaluate(() => window.opener === null), true);
  assert.equal(await detail.getByLabel("Thời gian overlay", { exact: true }).textContent(), source.overlayTimestamp);
  assert.deepEqual(JSON.parse(await detail.locator("pre").textContent()), source.overlayConfig);
  assert.equal(await detail.getByRole("link", { name: "Quay lại danh sách composition theo địa chỉ" }).getAttribute("href"), new URL(allPage.url()).pathname);
  await assertOriginalPreview(detail, detail.getByRole("img", { name: "Ảnh gốc không overlay" }), png);

  await allPage.getByRole("button", { name: "Trang tiếp" }).click();
  await allPage.getByRole("link", { name: "Chi tiết composition (tab mới)" }).last().waitFor();
  assert.deepEqual(await actualPaths(allPage), expectedPaths.slice(6));
  assert.equal(await allPage.getByRole("button", { name: "Trang tiếp" }).isDisabled(), true);
  const driveFilesBefore = db.prepare("SELECT id, drive_file_id FROM original_photos ORDER BY id").all();
  const uploads = [];
  detail.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/photos") uploads.push(request.url());
  });
  const creation = detail.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/compositions"));
  await reuse.click();
  const created = await creation;
  assert.equal(created.status(), 201);
  const { composition: reused } = await created.json();
  assert.notEqual(reused.id, source.id);
  assert.equal(reused.photoId, source.photoId);
  assert.equal(reused.addressId, source.addressId);
  assert.equal(reused.overlayTimestamp, "");
  assert.deepEqual(reused.overlayConfig, standardSource.overlayConfig);
  assert.deepEqual((await json(sourcePath)).composition, source);
  assert.deepEqual((await json(addressPath)).address, address);
  assert.deepEqual(db.prepare("SELECT id, drive_file_id FROM original_photos ORDER BY id").all(), driveFilesBefore);
  assert.deepEqual(uploads, []);
  await detail.waitForURL((url) => url.pathname === "/" && url.searchParams.get("composition") === reused.id);
  const reusedPanel = detail.getByRole("region", { name: "Composition", exact: true });
  await reusedPanel.getByText("Đã lưu composition", { exact: true }).waitFor();
  assert.equal(await reusedPanel.getByLabel("Ảnh gốc đã lưu").inputValue(), source.photoId);
  assert.equal(await reusedPanel.getByLabel("Địa chỉ đã lưu").inputValue(), source.addressId);
  assert.equal(await reusedPanel.getByLabel("Thời gian overlay").inputValue(), "");
  const reusedTimestamp = "2026-12-28T07:45:15";
  const editedReuse = detail.waitForResponse((response) => response.ok() && response.request().method() === "PATCH" && response.url().endsWith(`/api/compositions/${reused.id}`));
  await reusedPanel.getByLabel("Thời gian overlay").fill(reusedTimestamp);
  assert.equal((await (await editedReuse).json()).composition.overlayTimestamp, reusedTimestamp);
  assert.deepEqual((await json(sourcePath)).composition, source);
  await detail.goto(new URL("/compositions/feat005-missing-composition", base).href);
  await detail.getByRole("alert").filter({ hasText: "[not_found]" }).waitFor();
  await allPage.close();
  await detail.close();
  assert.deepEqual(errors, []);
  console.log(`PASS: guarded fake Drive + disposable SQLite preflight; composition upload/reselect, preview/PATCH, download/copy, SQLite failure/retry; queue cap 20, removal during save/reopen, queue/batch recovery; migration failure, changed source, target deletion rejects finalize, retry + cutover; address keyword/apply, recent-3, paginated view-more, authenticated unmodified previews, new-tab details, reuse with defaults/source unchanged/no upload and preselected editor; auth ${token ? "verified" : "disabled"}.`);
} catch (error) {
  const details = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(token ? details.replaceAll(token, "[redacted]") : details);
  process.exitCode = 1;
} finally {
  removeFault();
  db?.close();
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
