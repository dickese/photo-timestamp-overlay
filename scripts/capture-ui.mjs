// Browser UI capture for the Engineering Capability MVP.
//
// Usage: node scripts/capture-ui.mjs <baseURL> <outDir> <width> <height>
//
// Opens <baseURL> in headless Chromium (playwright-core; browser binary is
// resolved from PLAYWRIGHT_CHROMIUM_EXECUTABLE, a local Playwright browser
// cache, or a system Chrome/Edge install), captures a screenshot, and writes
// report.json next to it with title, footer text, console/page errors and
// failed requests. Exits 0 only when the page responds with HTTP 200.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [baseURL, outDir, widthArg, heightArg] = process.argv.slice(2);
if (!baseURL || !outDir) {
  console.error("usage: node scripts/capture-ui.mjs <baseURL> <outDir> [width] [height]");
  process.exit(2);
}
const viewport = {
  width: Number.parseInt(widthArg ?? "1280", 10) || 1280,
  height: Number.parseInt(heightArg ?? "800", 10) || 800,
};

function newestOf(dirs, candidates) {
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const revisions = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const revision of revisions) {
      for (const candidate of candidates) {
        const full = join(dir, revision, candidate);
        if (existsSync(full)) return full;
      }
    }
  }
  return null;
}

function resolveChromiumExecutable() {
  const fromEnv =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const localAppData = process.env.LOCALAPPDATA ?? "";
  const cached = newestOf(
    [join(localAppData, "ms-playwright")],
    [
      join("chrome-win", "chrome.exe"),
      join("chrome-headless-shell-win64", "chrome-headless-shell.exe"),
    ],
  );
  if (cached) return cached;

  const systemCandidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return systemCandidates.find((candidate) => existsSync(candidate)) ?? null;
}

mkdirSync(outDir, { recursive: true });

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
let httpStatus = null;
let title = "";
let footerText = "";
let textExcerpt = "";
let footerAssertion = { passed: false, missing: [] };
let browserVersion = "unknown";

const executablePath = resolveChromiumExecutable();
if (!executablePath) {
  console.error("No Chromium/Chrome/Edge executable found for playwright-core launch.");
  process.exit(1);
}

let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  browserVersion = browser.version();
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("requestfailed", (request) => {
    failedRequests.push({
      url: request.url(),
      error: request.failure()?.errorText ?? "requestfailed",
    });
  });

  const response = await page.goto(baseURL, { waitUntil: "networkidle", timeout: 30000 });
  httpStatus = response?.status() ?? null;
  await page.waitForTimeout(500);
  title = await page.title();
  footerText = await page
    .$eval("footer", (element) => element.innerText ?? "")
    .catch(() => "");
  const normalizedFooter = footerText.toLocaleLowerCase();
  const requiredFooterPhrases = [
    "hàng đợi nhiều ảnh",
    "xuất zip",
    "bốn dòng overlay",
    "không có backend",
    "cục bộ trong trình duyệt",
  ];
  footerAssertion = {
    passed: requiredFooterPhrases.every((phrase) => normalizedFooter.includes(phrase)),
    missing: requiredFooterPhrases.filter((phrase) => !normalizedFooter.includes(phrase)),
  };
  textExcerpt = await page
    .$eval("body", (element) => (element.innerText ?? "").slice(0, 4000))
    .catch(() => "");
  await page.screenshot({ path: join(outDir, "screenshot.png"), fullPage: false });
  await context.close();
} catch (error) {
  pageErrors.push(`capture failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser?.close().catch(() => {});
}

const report = {
  url: baseURL,
  httpStatus,
  title,
  footerText,
  footerAssertion,
  textExcerpt,
  consoleErrors,
  pageErrors,
  failedRequests,
  browserVersion,
  viewport,
  executablePath,
  capturedAt: new Date().toISOString(),
  screenshot: "screenshot.png",
};
writeFileSync(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ httpStatus, title, screenshot: join(outDir, "screenshot.png") }));

process.exit(httpStatus === 200 && footerAssertion.passed ? 0 : 1);
