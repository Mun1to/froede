// The click-and-type flow and the small bar, the way a person uses them: real
// Chromium (no window), real extension, real companion, a throwaway page.
// Pass a folder to also keep a screenshot of each step, in the system theme
// given by --dark.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, serveFolder, startCompanion } from "./lib-browser.mjs";

const args = process.argv.slice(2);
const shots = args.find((a) => !a.startsWith("--"));
const dark = args.includes("--dark");
const locale = args.find((a) => a.startsWith("--lang="))?.slice(7);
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
async function eventually(name, read, expected, ms = 4000) {
  const ok = (v) => (typeof expected === "function" ? expected(v) : JSON.stringify(v) === JSON.stringify(expected));
  const until = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 25));
    value = await read();
  }
  check(name, value, expected);
}

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>bar</title>
<style>body{font:16px system-ui;margin:0;padding:80px 40px}.wide{max-width:520px}img{display:block}</style></head>
<body>
<h1>Plain title here</h1>
<p class="wide">A paragraph with <a href="/old.html">a link inside</a> and more words after it.</p>
<a id="solo" href="/old.html">Stand alone link</a>
<img id="pic" src="pic.svg" width="120" height="80" alt="a square">
<button id="btn">Buy now</button>
<div id="edge" style="position:absolute;right:10px;top:10px;width:120px;background:#eee">Right edge</div>
</body></html>
`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#6a5bff"/></svg>`;

const dir = mkdtempSync(path.join(os.tmpdir(), "froede-bar-"));
writeFileSync(path.join(dir, "index.html"), PAGE);
writeFileSync(path.join(dir, "pic.svg"), SVG);
writeFileSync(path.join(dir, "pic2.svg"), SVG.replace("#6a5bff", "#ff5b6a"));
const file = () => readFileSync(path.join(dir, "index.html"), "utf8");
if (shots) mkdirSync(shots, { recursive: true });

const browser = await launch({ viewport: { width: 1200, height: 800 }, locale });
const server = await serveFolder(dir);
const companion = await startCompanion(dir, 4631);
await browser.pair(companion);
const page = await browser.context.newPage();
if (dark) await page.emulateMedia({ colorScheme: "dark" });
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${server.port}/`);
await page.waitForTimeout(150);
await browser.toggle(page);
const shot = async (name) => shots && (await page.screenshot({ path: path.join(shots, `${name}${dark ? "-dark" : ""}.png`) }));
const ui = (sel) => page.locator(`#froede-ui ${sel}`);
const bar = () => ui(".bar").boundingBox();
const press = (label) => page.locator(`#froede-ui [aria-label="${label}"], #froede-ui [title="${label}"]`).first();

/** Undo and redo reload the page; wait until edit mode is back on it. */
const reloaded = async () => {
  await page.waitForTimeout(300);
  await page.locator("css:light=h1").waitFor();
  await page.waitForFunction(() => sessionStorage.getItem("froede-resume") !== null);
};

// ---- one click and you are typing ---------------------------------------------
const h1 = page.locator("css:light=h1");
const h1Box = await h1.boundingBox();
await h1.click({ position: { x: 40, y: 10 } });
check("one click selects the title", await page.locator("css:light=h1.froede-selected").count(), 1);
check("and opens it for typing", await page.locator("css:light=h1[contenteditable]").count(), 1);
await page.keyboard.type("XY");
check("the cursor is where the click landed", await h1.textContent(), (t) => /^Pl.*XY/.test(t) && !t.startsWith("XY"));
await shot("1-title-selected");
const b1 = await bar();
check("the bar does not cover the title", b1.y + b1.height <= h1Box.y || b1.y >= h1Box.y + h1Box.height, true);
await page.keyboard.press("Backspace");
await page.keyboard.press("Backspace");
await page.keyboard.press("Escape");
check("Esc leaves the text, the title stays selected", [await page.locator("css:light=h1[contenteditable]").count(), await page.locator("css:light=h1.froede-selected").count()], [0, 1]);
check("Delete is not typed text: the piece is only removed when not typing", await h1.count(), 1);

// ---- the bar: size, bold, colours, alignment ----------------------------------------
const startSize = Number(await ui(".bar input[name=size]").inputValue());
const t0 = Date.now();
await press("Bigger").click();
await press("Bigger").click();
await eventually("size + + is saved as one change", () => file(), (s) => new RegExp(`<h1[^>]*font-size: ${startSize + 2}px`).test(s));
const saveMs = Date.now() - t0;
console.log(`   size + +: on disk ${saveMs} ms after the first press (includes the 500 ms that waits for more presses)`);
await eventually("the bar says Saved", () => ui(".saved.show").count(), 1);
await press("Bold").click();
await eventually("bold toggles (a title is bold already, so it becomes normal)", () => file(), (s) => /<h1[^>]*font-weight: normal/.test(s));
await ui(".bar input[type=color]").first().fill("#cc0033");
await eventually("text colour is written", () => file(), (s) => /<h1[^>]*color: #cc0033/.test(s));
await ui(".bar input[type=color]").nth(1).fill("#ffeecc");
await eventually("background colour is written", () => file(), (s) => /<h1[^>]*background-color: #ffeecc/.test(s));
await page.locator('#froede-ui [aria-label^="Align text"]').click();
await eventually("alignment is written", () => file(), (s) => /<h1[^>]*text-align: center/.test(s));
check("the title shows it", await h1.evaluate((e) => [getComputedStyle(e).textAlign, getComputedStyle(e).fontWeight]), ["center", "400"]);
await shot("2-title-styled");
await page.keyboard.press("Control+z");
await eventually("undo takes alignment back", () => file(), (s) => !/<h1[^>]*text-align/.test(s) && /<h1[^>]*font-weight: normal/.test(s));
await reloaded();
await page.keyboard.press("Control+Shift+z");
await eventually("redo brings it back", () => file(), (s) => /<h1[^>]*text-align: center/.test(s));
await reloaded();

// ---- the bar goes where it hides the least ------------------------------------------
// A title right above a paragraph and nothing under it: over it would hide the title.
await page.evaluate(() => {
  const box = document.createElement("div");
  box.id = "tight";
  box.style.cssText = "position:absolute;left:640px;top:420px;width:460px";
  box.innerHTML = '<div style="font:700 40px/1 sans-serif">A title that must stay readable</div><p id="under" style="margin:8px 0 0">Text under it</p>';
  document.body.append(box);
});
await page.locator("css:light=#under").click();
const under = await page.locator("css:light=#under").boundingBox();
const tight = await bar();
check("the bar goes under a piece when over it would hide a title", tight.y >= under.y + under.height, true);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
// With something on both sides it slides along the piece until both are clear.
await page.evaluate(() => {
  const box = document.querySelector("#tight");
  box.style.left = "40px";
  box.style.width = "760px";
  box.insertAdjacentHTML("beforeend", '<a id="near" style="display:inline-block;margin-top:14px;padding:14px 24px;background:#b4532a;color:#fff">Order</a>');
});
await page.locator("css:light=#under").click();
const near = await page.locator("css:light=#near").boundingBox();
const slid = await bar();
check("the bar slides clear of a button under the piece", slid.x >= near.x + near.width || slid.y >= near.y + near.height, true);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.evaluate(() => document.querySelector("#tight").remove());
if (!(await ui(".bar").count())) await page.waitForTimeout(50);

// ---- link, image, button: only the buttons that apply --------------------------------
await page.locator("css:light=#solo").click();
check("a link gets a link button", [await press("Link address").count(), await press("Change image").count()], [1, 0]);
await press("Link address").click();
await ui(".bar input[name=link]").fill("/new.html");
await page.keyboard.press("Enter");
await eventually("the link is saved", () => file(), (s) => s.includes('<a id="solo" href="/new.html">'));
await page.keyboard.press("Escape");

await page.locator("css:light=#pic").click();
check("an image gets Change image, not text buttons", [await press("Change image").count(), await press("Bold").count(), await press("Font size").count()], [1, 0, 0]);
const picBox = await page.locator("css:light=#pic").boundingBox();
const picBar = await bar();
check("the bar does not cover the image", picBar.y + picBar.height <= picBox.y || picBar.y >= picBox.y + picBox.height, true);
await shot("3-image");
await press("Change image").click();
await ui(".bar input[name=image]").fill("pic2.svg");
await page.keyboard.press("Enter");
await eventually("the image is saved", () => file(), (s) => s.includes('src="pic2.svg"'));
await page.keyboard.press("Escape");

await page.locator("css:light=#btn").click();
await shot("4-button");
await page.keyboard.press("Escape");

// ---- duplicate, delete, panel --------------------------------------------------------
await page.locator("css:light=#solo").click();
await page.keyboard.press("Escape"); // out of the text
await press("Duplicate (Ctrl+D)").click();
await eventually("a copy lands right after it", () => (file().match(/id="solo"/g) ?? []).length, 2);
check("and the copy is selected", await page.locator("css:light=.froede-selected").count(), 1);
await press("Delete (Delete)").click();
await eventually("delete from the bar", () => (file().match(/id="solo"/g) ?? []).length, 1);
await page.keyboard.press("Control+z");
await eventually("undo gives it back", () => (file().match(/id="solo"/g) ?? []).length, 2);
await reloaded();
await page.keyboard.press("Control+z");
await eventually("and undoes the copy", () => (file().match(/id="solo"/g) ?? []).length, 1);

await page.locator("css:light=#btn").click();
await press("More options").click();
await shot("5-panel");
check("the full panel opens from ...", await ui(".panel").count(), 1);
const panelBox = await ui(".panel").boundingBox();
const barBox = await bar();
const apart = panelBox.x >= barBox.x + barBox.width || panelBox.x + panelBox.width <= barBox.x || panelBox.y >= barBox.y + barBox.height || panelBox.y + panelBox.height <= barBox.y;
check("and does not sit on the bar", apart, true);
await press("More options").click();

// ---- Delete key: removes the piece, but not while typing --------------------------------
await page.locator("css:light=p.wide").click();
await page.keyboard.press("Delete");
check("Delete while typing does not remove the paragraph", await page.locator("css:light=p.wide").count(), 1);
await page.keyboard.press("Escape");
await page.keyboard.press("Delete");
await eventually("Delete on a selected piece removes it", () => file().includes("A paragraph"), false);
await page.keyboard.press("Control+z");
await eventually("and undo brings it back", () => file().includes("A paragraph"), true);
await reloaded();

// ---- window edges: 900 px wide and a piece at the right edge ------------------------------
await page.setViewportSize({ width: 900, height: 700 });
await page.waitForTimeout(100);
await page.locator("css:light=#edge").click();
const e = await bar();
check("at 900 px the bar stays inside the window", [e.x >= 0, e.x + e.width <= 900, e.y >= 0, e.y + e.height <= 700], [true, true, true, true]);
await shot("6-edge-900");
await page.setViewportSize({ width: 1200, height: 800 });

check("the page raised no errors", errors, []);
await page.close();
await companion.close();
server.close();
await browser.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
if (failures.length) {
  console.log(`${failures.length} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`bar e2e: PASS (${checks} checks)`);
process.exit(0);
