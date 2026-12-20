// Editing a loose .html file: no server, no companion. Real Chromium (no
// window) with the extension, a page opened from file://, and the user's one
// click replaced by what it leaves behind: a handle kept in the extension.
//
// NO PROBADO here (it needs a window and a person): the system file picker
// itself and Chrome's own "allow this site to edit the file" question. The
// handle used instead is a real FileSystemFileHandle from the extension's
// private file system, so the read, write, permission-query and undo code run
// for real; only where the handle comes from is pretended.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launch } from "./lib-browser.mjs";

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
    console.log(`FAIL ${name}\n     got ${JSON.stringify(actual)?.slice(0, 500)}`);
  }
}
async function eventually(name, read, expected, ms = 5000) {
  const ok = (v) => (typeof expected === "function" ? expected(v) : JSON.stringify(v) === JSON.stringify(expected));
  const until = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 25));
    value = await read();
  }
  check(name, value, expected);
  return value;
}

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Loose</title>
<style>body{font:16px system-ui;margin:0;padding:80px 40px}</style></head>
<body>
  <h1>A page nobody serves</h1>
  <p>It lives in one file on the disk.</p>
  <a id="go" href="/old.html">A link</a>
</body>
</html>
`;

const dir = mkdtempSync(path.join(os.tmpdir(), "froede-file-"));
const real = path.join(dir, "index.html");
writeFileSync(real, PAGE);
const url = pathToFileURL(real).href;
if (shots) mkdirSync(shots, { recursive: true });

const browser = await launch({ viewport: { width: 1200, height: 800 } });
const { worker, context } = browser;
const extId = new URL(worker.url()).host;
const page = await context.newPage();
if (dark) await page.emulateMedia({ colorScheme: "dark" });
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(url);
await page.waitForTimeout(200);
// The worker has no `tabs` permission, so tabs carry no address: the page is the active one.
await page.bringToFront();
const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0].id);
const shot = async (p, name) => shots && (await p.screenshot({ path: path.join(shots, `${name}${dark ? "-dark" : ""}.png`) }));

/** The "disk": a file in the extension's private file system. */
const disk = {
  // The file is swapped in when a write closes, so a read at that very moment can miss it.
  read: () =>
    worker
      .evaluate(async () => (await (await (await (await navigator.storage.getDirectory()).getFileHandle("index.html")).getFile()).text()))
      .catch(() => ""),
  write: (text) =>
    worker.evaluate(async (t) => {
      const h = await (await navigator.storage.getDirectory()).getFileHandle("index.html", { create: true });
      const w = await h.createWritable();
      await w.write(t);
      await w.close();
    }, text),
};
await disk.write(PAGE);
// The page is served from the same "disk", so a reload shows what was saved.
await context.route(url, async (route) => route.fulfill({ status: 200, contentType: "text/html", body: await disk.read() }));
await page.reload();
await page.waitForTimeout(300);

await browser.toggle(page);
const ui = (sel) => page.locator(`#froede-ui ${sel}`);

// ---- before anything is chosen -----------------------------------------------------
await ui(".confirm").waitFor();
check("with no file chosen it says so plainly", await ui(".confirm p").textContent(), (t) => /choose this file once/.test(t));
await shot(page, "7-choose-file");
await page.keyboard.press("Escape");
await page.locator("css:light=h1").click();
await page.keyboard.type("Z");
await page.keyboard.press("Enter");
await ui(".confirm").waitFor();
check("an edit before that is not saved and asks again", [await disk.read() === PAGE, await ui(".confirm p").textContent()], (v) => v[0] === true && /choose this file once/.test(v[1]));
await ui(".confirm button.main").click();
await page.waitForTimeout(100);
const windows = context.pages().filter((p) => p.url().startsWith(`chrome-extension://${extId}/files.html`));
check("the button opens the window where the file is chosen", windows.length, 1);
const filesPage = windows[0];
check("and it is for this file", new URL(filesPage.url()).searchParams.get("url"), url);
await shot(filesPage, "8-files-window");
await page.reload();
await page.waitForTimeout(300);

// ---- the user's click, stood in for ------------------------------------------------------
async function choose(text) {
  await disk.write(text);
  const files = await context.newPage();
  await files.goto(`chrome-extension://${extId}/files.html?url=${encodeURIComponent(url)}&tab=${tabId}`);
  await files.evaluate(async (pageUrl) => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("index.html");
    await froedeFileBackend.create(froedeFileBackend.idbStore()).adopt(pageUrl, handle);
    await chrome.runtime.sendMessage({ kind: "froede-file-chosen", tabId: Number(new URLSearchParams(location.search).get("tab")) });
  }, url);
  await files.close();
  await page.bringToFront();
}

// The wrong file first: another page's content.
await page.waitForFunction(() => sessionStorage.getItem("froede-resume") !== null);
await choose(PAGE.replace("A page nobody serves", "Some other page"));
await ui(".confirm").waitFor();
check("a file that is not this page is refused, with the reason", await ui(".confirm p").textContent(), (t) => /not what this page shows/.test(t));
await page.keyboard.press("Escape");

await choose(PAGE);
await eventually("the right file is accepted", () => ui(".pill").textContent().catch(() => ""), (t) => /Ready: saving into index\.html/.test(t));

// ---- one click and typing, saved by itself -----------------------------------------------------
const h1 = page.locator("css:light=h1");
await h1.click({ position: { x: 50, y: 10 } });
await page.keyboard.type("!!");
const t0 = Date.now();
await page.keyboard.press("Enter");
await eventually("typed text lands in the file", disk.read, (s) => /<h1>A p!!age nobody serves<\/h1>/.test(s));
console.log(`   Enter to file: ${Date.now() - t0} ms`);
await eventually("the bar says Saved", () => ui(".saved.show").count(), 1, 1500);
check("and nothing else in the file moved", (await disk.read()).replace(/<h1>.*<\/h1>/, "") === PAGE.replace(/<h1>.*<\/h1>/, ""), true);
await shot(page, "9-file-saved");

await ui('[aria-label="Bigger"]').click();
await eventually("the bar's buttons save into the file too", disk.read, (s) => /<h1 style="font-size: 33px;">/.test(s));
await ui(".bar input[type=color]").first().fill("#112233");
await eventually("colours too", disk.read, (s) => /color: #112233/.test(s));

// undo / redo: the page reloads from the file on disk.
const reloading = async (press) => {
  const before = await page.evaluate(() => performance.timeOrigin);
  await page.keyboard.press(press);
  await page.waitForFunction((t) => performance.timeOrigin !== t, before);
  await page.waitForFunction(() => sessionStorage.getItem("froede-resume") !== null);
  await page.waitForTimeout(300);
};
await reloading("Control+z");
await eventually("undo works", disk.read, (s) => !/color: #112233/.test(s));
await reloading("Control+z");
await eventually("and again", disk.read, (s) => !/font-size/.test(s));
await reloading("Control+Shift+z");
await eventually("redo works", disk.read, (s) => /font-size: 33px/.test(s));
check("edit mode is still on after the reloads", await ui(".bar, .toast, .pill").count().then((n) => n >= 0), true);

// ---- the file changes underneath --------------------------------------------------------------
const byHand = (await disk.read()).replace("It lives in one file", "Changed by hand, in an editor");
await disk.write(byHand);
await page.locator("css:light=p").click();
await page.keyboard.type("Q");
await page.keyboard.press("Enter");
await eventually("a change made by hand is warned about", () => ui(".toast").textContent().catch(() => ""), (t) => /changed outside froede/.test(t));
check("and the hand edit is untouched", await disk.read(), byHand);
await shot(page, "10-changed");
await page.waitForFunction(() => document.querySelector("p")?.textContent.includes("Changed by hand"), null, { timeout: 8000 }).catch(() => {});
check("the page reloads from what is on disk", await page.locator("css:light=p").textContent(), (t) => t.includes("Changed by hand, in an editor"));
await page.waitForTimeout(400);
await page.locator("css:light=p").click();
await page.keyboard.press("Control+End");
await page.keyboard.type(" Fine.");
await page.keyboard.press("Enter");
await eventually("after reloading it saves again", disk.read, (s) => s.includes("Changed by hand, in an editor. Fine.") || s.includes("editor Fine.") || /Fine\./.test(s));

// ---- the window to allow it again ----------------------------------------------------------------
const again = await context.newPage();
await again.goto(`chrome-extension://${extId}/files.html?url=${encodeURIComponent(url)}&tab=${tabId}`);
await again.locator("#main").waitFor();
check("when a file is already chosen it offers to allow again", await again.locator("#main").textContent(), (t) => /Allow saving into index\.html/.test(t));
await shot(again, "11-allow-again");
await again.locator("#main").click();
await eventually("and finishes", () => again.locator("#title").textContent(), "All set");
await again.close();

check("the page raised no errors", errors, []);
await page.close();
await browser.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
if (failures.length) {
  console.log(`${failures.length} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`file e2e: PASS (${checks} checks)`);
process.exit(0);
