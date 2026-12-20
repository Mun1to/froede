// How long a change takes from the key or button until it is in the file, on a
// page served from localhost with the real companion. Run it once per build:
//   node scripts/measure-save.mjs                       (this build)
//   node scripts/measure-save.mjs --extension <dist>    (another build to compare)
// The old build opens text with a double click and has its size box in the big
// panel; the new one opens it with one click and has it in the small bar, so
// `--old` picks the old way of reaching the same two actions.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, serveFolder, startCompanion } from "./lib-browser.mjs";

const args = process.argv.slice(2);
const old = args.includes("--old");
const extension = args.find((a, i) => args[i - 1] === "--extension");
const RUNS = 15;

const dir = mkdtempSync(path.join(os.tmpdir(), "froede-measure-"));
const html = `<!doctype html><html><body style="margin:0;padding:60px"><h1>Title</h1><p id="p">A paragraph to rewrite</p></body></html>\n`;
writeFileSync(path.join(dir, "index.html"), html);
const file = () => readFileSync(path.join(dir, "index.html"), "utf8");

const browser = await launch({ extension, viewport: { width: 1200, height: 800 } });
const server = await serveFolder(dir);
const companion = await startCompanion(dir, 4641);
await browser.pair(companion);
const page = await browser.context.newPage();
await page.goto(`http://127.0.0.1:${server.port}/`);
await page.waitForTimeout(200);
await browser.toggle(page);

async function until(test, ms = 3000) {
  const start = performance.now();
  while (!test(file())) {
    if (performance.now() - start > ms) return NaN;
    await new Promise((r) => setTimeout(r, 1));
  }
  return performance.now() - start;
}
const stats = (xs) => {
  const s = xs.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  return { median: s[Math.floor(s.length / 2)]?.toFixed(0), p90: s[Math.floor(s.length * 0.9)]?.toFixed(0), n: s.length };
};

const text = [];
const size = [];
for (let i = 0; i < RUNS; i++) {
  const p = page.locator("css:light=#p");
  if (old) await p.dblclick();
  else await p.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(`Run ${i}`);
  await page.keyboard.press("Enter"); // released here: the clock starts after this press returns
  const t = performance.now();
  const ms = await until((f) => f.includes(`>Run ${i}<`));
  text.push(ms);
  void t;
  if (!old) await page.keyboard.press("Escape"); // the new build keeps the piece selected after typing

  await page.locator("css:light=h1").click();
  if (!old) await page.keyboard.press("Escape"); // out of the text, still selected
  const box = old ? page.locator("#froede-ui .panel input[name=size]") : page.locator("#froede-ui .bar input[name=size]");
  await box.fill(String(20 + i));
  await page.keyboard.press("Enter");
  size.push(await until((f) => f.includes(`font-size: ${20 + i}px`)));
  await page.keyboard.press("Escape"); // deselect
}
console.log(`${old ? "old" : "new"} build, ${RUNS} runs, ms from the key press to the file:`);
console.log("  text, Enter:      ", stats(text));
console.log("  size box, Enter:  ", stats(size));
await page.close();
await companion.close();
server.close();
await browser.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
