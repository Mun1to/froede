// The window from the toolbar button, in each of its cases and in both
// languages. It is opened as a page of the extension with `?url=` standing in
// for the tab in front (the real button cannot be pressed without a window).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launch, serveFolder, startCompanion } from "./lib-browser.mjs";

const args = process.argv.slice(2);
const shots = args.find((a) => !a.startsWith("--"));
const dark = args.includes("--dark");
const failures = [];
let checks = 0;
function check(name, actual, expected) {
  checks++;
  const ok = typeof expected === "function" ? expected(actual) : JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures.push(name);
    console.log(`FAIL ${name}\n     got ${JSON.stringify(actual)?.slice(0, 400)}`);
  }
}
if (shots) mkdirSync(shots, { recursive: true });

const dir = mkdtempSync(path.join(os.tmpdir(), "froede-popup-"));
writeFileSync(path.join(dir, "index.html"), "<!doctype html><html><body><h1>Hi</h1></body></html>\n");
const fileUrl = pathToFileURL(path.join(dir, "index.html")).href;
const server = await serveFolder(dir);
const companion = await startCompanion(dir, 4651);

for (const locale of ["en-US", "es-ES"]) {
  const es = locale === "es-ES";
  const browser = await launch({ locale });
  const extId = new URL(browser.worker.url()).host;
  const tag = `${es ? "es" : "en"}${dark ? "-dark" : ""}`;
  const popup = async (url, name, { wait = 400, tab } = {}) => {
    const page = await browser.context.newPage();
    if (dark) await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 340, height: 360 });
    await page.goto(`chrome-extension://${extId}/popup.html?url=${encodeURIComponent(url)}${tab === undefined ? "" : `&tab=${tab}`}`);
    await page.waitForFunction(() => document.getElementById("say").textContent !== "");
    await page.waitForTimeout(wait);
    if (shots) await page.screenshot({ path: path.join(shots, `popup-${name}-${tag}.png`), fullPage: true });
    const say = await page.locator("#say").textContent();
    return { page, say };
  };

  // a file on the disk
  let { page, say } = await popup(fileUrl, "file");
  // The page itself is not open in a tab, so froede is "not running" there: the
  // message for that case is what shows up, and it is the honest one.
  check(`${tag}: a file with no page open says to reload`, say, (t) => (es ? /Recárgala/.test(t) : /Reload the page/.test(t)));
  await page.close();

  // a file on the disk with its page open: nothing chosen yet, then chosen
  const filePage = await browser.context.newPage();
  await filePage.goto(fileUrl);
  await filePage.waitForTimeout(250);
  await filePage.bringToFront();
  const tabId = await browser.worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0].id);
  ({ page, say } = await popup(`${fileUrl}`, "file-new", { tab: tabId }));
  check(`${tag}: a file with its page open says to choose it once`, say, (t) => (es ? /solo la primera vez/.test(t) : /only the first time/.test(t)));
  check(`${tag}: and offers Edit`, await page.locator("#toggle").isVisible(), true);
  await page.close();
  const helper = await browser.context.newPage();
  await helper.goto(`chrome-extension://${extId}/files.html?url=${encodeURIComponent(fileUrl)}&tab=${tabId}`);
  await helper.evaluate(async (u) => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle("index.html", { create: true });
    await froedeFileBackend.create(froedeFileBackend.idbStore()).adopt(u, h);
  }, fileUrl);
  await helper.close();
  await filePage.waitForTimeout(300);
  ({ page, say } = await popup(`${fileUrl}`, "file-ready", { tab: tabId }));
  check(`${tag}: once chosen it says it is ready`, say, (t) => (es ? /Listo: cada cambio/.test(t) : /Ready: every change/.test(t)));
  await page.close();
  await filePage.close();

  // a localhost page, not connected
  ({ page, say } = await popup(`http://127.0.0.1:${server.port}/`, "local-off"));
  check(`${tag}: localhost without a token says to run npx froede`, say, (t) => /npx froede/.test(t));
  check(`${tag}: and the connection box is open`, await page.locator("#connection").evaluate((d) => d.open), true);
  await page.close();

  // connected
  await browser.pair(companion);
  ({ page, say } = await popup(`http://127.0.0.1:${server.port}/`, "local-on", { wait: 900 }));
  check(`${tag}: connected says so`, say, (t) => (es ? /Conectado a tu proyecto/.test(t) : /Connected to your project/.test(t)));
  check(`${tag}: and the Edit button shows`, await page.locator("#toggle").isVisible(), true);
  await page.close();

  // somewhere else
  ({ page, say } = await popup("https://example.com/", "other"));
  check(`${tag}: other pages say what froede is for`, say, (t) => (es ? /localhost/.test(t) && /archivos HTML/.test(t) : /HTML files/.test(t)));
  check(`${tag}: and offer nothing to press`, await page.locator("#toggle").isVisible(), false);
  await page.close();

  // the bar over a page speaks the same language
  const site = await browser.context.newPage();
  await site.goto(`http://127.0.0.1:${server.port}/`);
  await site.waitForTimeout(200);
  await browser.toggle(site);
  await site.locator("css:light=h1").click();
  const names = await site.evaluate(() => [...document.querySelector("#froede-ui").shadowRoot.querySelectorAll(".bar [aria-label]")].map((e) => e.getAttribute("aria-label")));
  check(`${tag}: the bar is in the browser's language`, names.includes(es ? "Más grande" : "Bigger"), true);
  check(`${tag}: and so is its Saved`, await site.evaluate(() => document.querySelector("#froede-ui").shadowRoot.querySelector(".saved").textContent.trim()), es ? "Guardado" : "Saved");
  await site.close();
  await browser.close();
}

await companion.close();
server.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
if (failures.length) {
  console.log(`${failures.length} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`popup e2e: PASS (${checks} checks)`);
process.exit(0);
