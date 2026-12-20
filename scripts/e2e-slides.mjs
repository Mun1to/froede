// Edits a deck the way a person would: real Chromium, real extension, real
// companion, on a throwaway copy of examples/slides and examples/slides-built.
// Headless and muted. Pass a folder to also keep screenshots of each step.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { launch, repo, serveFolder, startCompanion, tempCopy } from "./lib-browser.mjs";

const args = process.argv.slice(2);
const shots = args.find((a) => !a.startsWith("--"));
/** `--only=react,links` runs just those sections. */
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
async function section(name, run) {
  if (only && !only.includes(name)) return;
  const start = Date.now();
  const watchdog = setTimeout(() => {
    console.log(`FAIL ${name}: stuck after "${lastCheck}"`);
    process.exit(1);
  }, 90_000);
  await run();
  clearTimeout(watchdog);
  console.log(`  ${name}: ${((Date.now() - start) / 1000).toFixed(1)} s`);
}
const failures = [];
let checks = 0;
let lastCheck = "the start";

function check(name, actual, expected) {
  checks++;
  lastCheck = name;
  const ok =
    typeof expected === "function" ? expected(actual) : JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) return;
  failures.push(name);
  const brief = (v) => {
    const text = JSON.stringify(v) ?? "undefined";
    return text.length > 600 ? `${text.slice(0, 600)}... (${text.length})` : text;
  };
  console.log(`FAIL ${name}\n     got ${brief(actual)}${typeof expected === "function" ? "" : `\n     expected ${brief(expected)}`}`);
}

/** Polls instead of sleeping: saving takes as long as it takes. */
async function eventually(name, read, expected, ms = 4000) {
  const ok = (v) =>
    typeof expected === "function" ? expected(v) : JSON.stringify(v) === JSON.stringify(expected);
  const until = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 25));
    value = await read();
  }
  check(name, value, expected);
  return value;
}

const near = (value, slack = 1.5) => (n) => typeof n === "number" && Math.abs(n - value) <= slack;

const browser = await launch();
const errors = [];

function tempFiles(files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "froede-fixture-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) };
}

/** One fixture: its own copy, server, companion and page. */
async function open(example, { port, site = ".", root = ".", args = [], hash = "", files } = {}) {
  const copy = files ? tempFiles(files) : tempCopy(path.join(repo, "examples", example));
  const served = path.join(copy.dir, site);
  const server = await serveFolder(served);
  const companion = await startCompanion(path.join(copy.dir, root), port, args);
  await browser.pair(companion);
  const page = await browser.context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => errors.push(`${example}: ${e.message}`));
  await page.goto(`http://127.0.0.1:${server.port}/${hash}`);
  await page.waitForTimeout(150);
  const self = {
    page,
    dir: copy.dir,
    file: (name = path.join(site, "index.html")) =>
      readFileSync(path.join(copy.dir, name), "utf8").replaceAll("\r\n", "\n"),
    shot: async (name) => {
      if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
    },
    /** Waits for the companion's answer: a toast, or the small "Saved" for the normal case. */
    said: async (text) => {
      if (text === "saved to") {
        const either = page.locator(`#froede-ui .toast:has-text("${text}"), #froede-ui .saved.show, #froede-ui .pill`).first();
        await either.waitFor({ timeout: 5000 }).catch(() => {});
        const toast = await page.locator("#froede-ui .toast").textContent({ timeout: 300 }).catch(() => null);
        if (toast && toast.includes(text)) return toast;
        return either.textContent({ timeout: 300 }).then((t) => `saved to ${t.trim()}`, () => null);
      }
      const toast = page.locator("#froede-ui .toast", { hasText: text });
      await toast.waitFor({ timeout: 5000 }).catch(() => {});
      return page.locator("#froede-ui .toast").textContent({ timeout: 300 }).catch(() => null);
    },
    drag: async (from, dx, dy, { alt = true } = {}) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      if (alt) await page.keyboard.down("Alt"); // no snapping: exact numbers
      await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 3 });
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 3 });
      await page.mouse.up();
      if (alt) await page.keyboard.up("Alt");
    },
    async close() {
      await page.close();
      await companion.close();
      server.close();
      copy.remove();
    },
  };
  return self;
}

// ---- the hand-written deck ---------------------------------------------------
await section("deck", async () => {
  const deck = await open("slides", { port: 4611 });
  const { page } = deck;
  const original = deck.file();
  const slide = () =>
    page.evaluate(() => [...document.querySelectorAll(".slide")].findIndex((s) => s.classList.contains("active")) + 1);
  const heads = (html = deck.file()) =>
    [...html.matchAll(/<h[12][^>]*>(.*?)<\/h[12]>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").split(" ")[0]);
  const rows = page.locator("#froede-ui .strip > ol > li");
  const settled = async (n) => {
    await page.waitForFunction(
      (want) => {
        const strip = document.querySelector("#froede-ui")?.shadowRoot?.querySelector(".strip");
        const on = strip ? [...strip.querySelectorAll("li")].findIndex((li) => li.classList.contains("on")) + 1 : 0;
        const active = [...document.querySelectorAll(".slide")].findIndex((s) => s.classList.contains("active")) + 1;
        return on === want && active === want;
      },
      n,
      { timeout: 6000 },
    ).catch(() => {});
    return slide();
  };

  check("the deck is recognised", (await browser.toggle(page)).enabled, true);
  check("every slide is in the list", await rows.count(), 6);
  check("the list names them", await rows.nth(1).getAttribute("aria-label"), "Slide 2: People come for the stories.");
  await eventually(
    "each miniature shows its own slide",
    () => page.evaluate(() =>
      [...document.querySelector("#froede-ui").shadowRoot.querySelectorAll(".thumb")].map((t) => {
        const s = t.shadowRoot?.querySelector(".slide");
        const title = s?.querySelector("h1, h2");
        return s ? [getComputedStyle(s).display, getComputedStyle(title).visibility, getComputedStyle(title).opacity].join() : null;
      }),
    ),
    Array(6).fill("flex,visible,1"),
  );
  await deck.shot("1-deck");

  // Nothing froede draws may sit on the slide.
  const boxes = await page.evaluate(() => {
    const root = document.querySelector("#froede-ui").shadowRoot;
    const r = (el) => el.getBoundingClientRect();
    const s = r(document.querySelector(".slide.active"));
    return { left: s.left - r(root.querySelector(".strip")).right, right: r(root.querySelector(".panel")).left - s.right };
  });
  check("the slide is not covered on the left", boxes.left, (n) => n >= 0);
  check("the slide is not covered on the right", boxes.right, (n) => n >= 0);

  // Going from slide to slide.
  await rows.nth(3).click();
  check("a click on the list goes to that slide", await settled(4), 4);
  await page.keyboard.press("ArrowDown");
  check("arrows go one by one", await settled(5), 5);
  await page.keyboard.press("Home");
  check("Home goes to the first", await settled(1), 1);

  // What used to make the deck run away.
  await page.locator("css:light=.slide.active .lantern").click();
  check("a click on a drawing stays on the slide", await slide(), 1);
  await page.locator("css:light=.slide.active h1").click();
  check("one click on a title with a highlighted word opens it for typing", await page.locator("css:light=h1[contenteditable]").count(), 1);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("PageDown");
  await page.locator("css:light=.slide.active h1").click({ position: { x: 30, y: 30 } });
  check("keys and clicks while typing stay in the text", [await slide(), await page.locator("css:light=h1[contenteditable]").count()], [1, 1]);
  await page.keyboard.press("Escape");
  check("Esc leaves the text and keeps the piece selected", [await page.locator("css:light=h1[contenteditable]").count(), await page.locator("css:light=.slide.active h1.froede-selected").count()], [0, 1]);
  check("the text is as it was", await page.locator("css:light=.slide.active h1").innerHTML(), 'The city is <span class="lit">quieter</span> after ten.');
  check("and writes nothing", deck.file() === original, true);

  // Text with a highlighted word, saved without touching the highlight.
  await page.locator("css:light=.slide.active h1 .lit").dblclick();
  await page.keyboard.type("calmer");
  await deck.shot("2-text");
  await page.keyboard.press("Enter");
  check("text is saved, and says so in the bar", await deck.said("saved to"), (t) => /Saved/.test(t ?? ""));
  check(
    "only the word changed in the file",
    deck.file(),
    original.replace('<span class="lit">quieter</span>', '<span class="lit">calmer</span>'),
  );

  // Deleting the highlighted word first and typing after keeps the highlight too.
  await page.locator("css:light=.slide.active h1 .lit").dblclick();
  await page.keyboard.press("Backspace");
  await page.keyboard.type("softer");
  await page.keyboard.press("Enter");
  await eventually("highlight kept after emptying it", () => deck.file().match(/<h1.*<\/h1>/)?.[0],
    '<h1 class="in">The city is <span class="lit">softer</span> after ten.</h1>');

  // Plain text.
  await page.locator("css:light=.slide.active p").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Twelve people, one lantern.");
  await page.keyboard.press("Enter");
  await eventually("plain text is saved", () => deck.file(), (s) => s.includes('<p class="in" style="--i:2">Twelve people, one lantern.</p>'));

  // Moving on a scaled stage: on screen it follows the mouse exactly.
  const title = page.locator("css:light=.slide.active h1");
  const scale = await page.evaluate(() => {
    const s = document.querySelector(".slide.active");
    return s.getBoundingClientRect().width / s.offsetWidth;
  });
  const from = await title.boundingBox();
  await page.mouse.move(from.x + 40, from.y + 30);
  await page.mouse.down();
  await page.keyboard.down("Alt");
  await page.mouse.move(from.x + 100, from.y + 70, { steps: 4 });
  const panelX = () => page.locator("#froede-ui .panel input[name=x]").inputValue().then(Number);
  const midway = await panelX();
  await page.mouse.move(from.x + 130, from.y + 90, { steps: 3 });
  check("the numbers follow the mouse", (await panelX()) - midway, near(30 / scale, 2));
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const moved = await title.boundingBox();
  check("it follows the mouse (x)", moved.x - from.x, near(90));
  check("it follows the mouse (y)", moved.y - from.y, near(60));
  const translate = () => {
    const m = deck.file().match(/<h1 style="translate: (-?\d+)px (-?\d+)px/);
    return m && [Number(m[1]), Number(m[2])];
  };
  const written = await eventually("the file gets slide pixels, not screen ones", translate, (v) =>
    Array.isArray(v) && near(90 / scale)(v[0]) && near(60 / scale)(v[1]));
  await deck.shot("3-moved");

  // Arrow keys nudge the selection instead.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await eventually("arrows nudge the selected piece", () => translate()?.[0] - written?.[0], 11);
  check("without changing slide", await slide(), 1);

  // Resizing, in slide pixels too.
  const width = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".slide.active h1")).width));
  const wide = await width();
  check("the panel says the real width", Number(await page.locator("#froede-ui .panel input[name=w]").inputValue()), near(wide));
  const grip = await page.locator("#froede-ui .handle.se").boundingBox();
  await deck.drag({ x: grip.x + 6, y: grip.y + 6 }, -60, 0);
  check("resizing follows the mouse", await width(), near(wide - 60 / scale, 2));
  await eventually("and is saved in px on a fixed stage", () => deck.file(), (s) => new RegExp(`<h1 style="[^"]*width: ${Math.round(wide - 60 / scale)}px`).test(s));

  // Sizes from the panel, twice in a row.
  const size = page.locator("#froede-ui .panel input[name=size]");
  for (const px of ["120", "110"]) {
    await size.fill(px);
    await size.press("Enter");
    await eventually(`letter size ${px}`, () => deck.file(), (s) => s.includes(`font-size: ${px}px`));
  }

  // Undo shows on the page too, and edit mode is still on after it.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await page.waitForLoadState();
  await deck.said("undid");
  check("undo reaches the file", deck.file(), (s) => s.includes("font-size: 120px"));
  check("undo reaches the page", await page.locator("css:light=.slide.active h1").evaluate((h) => h.style.fontSize), "120px");
  check("edit mode survives", await rows.count(), 6);

  // Slides: reorder by dragging, with the keyboard, duplicate, delete.
  check("heads before", heads(), ["The", "People", "Four", "12", "18", "See"]);
  const a = await rows.nth(1).boundingBox();
  const b = await rows.nth(3).boundingBox();
  await page.mouse.move(a.x + 100, a.y + 40);
  await page.mouse.down();
  await page.mouse.move(b.x + 100, b.y + b.height / 2, { steps: 6 });
  await page.mouse.move(b.x + 100, b.y + b.height - 10, { steps: 3 });
  await deck.shot("4-reorder");
  await page.mouse.up();
  check("dragged slide lands in its place", await settled(4), 4);
  check("the file has the new order", heads(), ["The", "Four", "12", "People", "18", "See"]);
  check("comments travel with their slide", deck.file(), (s) => /<!-- why people sign up -->\n\s*<section class="slide" id="why">/.test(s));
  await page.keyboard.press("Alt+ArrowUp");
  check("Alt and arrow moves it back one", await settled(3), 3);
  check("in the file as well", heads(), ["The", "Four", "People", "12", "18", "See"]);

  await page.keyboard.press("Control+d");
  check("the copy opens", await settled(4), 4);
  check("the copy is in the file", heads(), ["The", "Four", "People", "People", "12", "18", "See"]);
  check("with an id of its own", (deck.file().match(/id="why"/g) ?? []).length, 1);
  await page.keyboard.press("Delete");
  await deck.said("deleted");
  await page.waitForFunction(() => document.querySelectorAll(".slide").length === 6).catch(() => {});
  check("the copy is gone", heads(), ["The", "Four", "People", "12", "18", "See"]);

  // All the way back.
  for (let i = 0; i < 12; i++) {
    const undo = page.locator("#froede-ui .strip header button").first();
    if (await undo.isDisabled()) break;
    const loaded = page.waitForEvent("load");
    await undo.click();
    await loaded;
    await deck.said("undid");
  }
  check("undoing everything leaves the file as it was", deck.file() === original, true);

  // Off means off.
  await page.keyboard.press("Escape");
  check("nothing is left behind", await page.evaluate(() => [
    document.querySelector("#froede-ui")?.shadowRoot?.querySelectorAll(".strip, .panel, .handle").length ?? 0,
    document.documentElement.className,
    document.documentElement.getAttribute("style"),
  ]), [0, "", null]);
  const at = await slide();
  await page.keyboard.press("ArrowRight");
  check("the deck has its keys again", await slide(), at + 1);
  await deck.close();
});

// ---- a deck made by a script ---------------------------------------------------
await section("built", async () => {
for (const reachable of [true, false]) {
  // The same deck twice: froede started where the sources are, then inside
  // the output folder, where all it can do is warn.
  const deck = await open("slides-built", {
    port: reachable ? 4612 : 4613,
    site: "public",
    root: reachable ? "." : "public",
    args: reachable ? ["--site", "public"] : [],
  });
  const { page } = deck;
  await browser.toggle(page);
  await eventually(`${reachable}: says the page is generated`, () => page.locator("#froede-ui .strip footer").textContent(), (t) =>
    /build\.mjs makes this page/.test(t ?? "") && /erases/.test(t ?? "") === !reachable);
  await page.locator("#froede-ui .strip > ol > li").nth(1).click();
  await page.locator("#froede-ui .strip > ol > li.on").filter({ hasText: "2" }).waitFor();
  const before = deck.file("parts/plan.html");
  const h2 = page.locator("css:light=.slide.on h2");
  await h2.dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("A new heading");
  await page.keyboard.press("Enter");
  const said = await deck.said("saved to");
  check(`${reachable}: the page is saved`, deck.file(), (s) => s.includes("A new heading"));
  if (reachable) {
    check("the source is saved as well", deck.file("parts/plan.html"), before.replace(/<h2>.*<\/h2>/, "<h2>A new heading</h2>"));
    check("and it says so", said, (t) => /plan\.html/.test(t ?? ""));
  } else {
    check("the command to fix it is whole", await page.locator("#froede-ui .strip footer code").evaluate((c) => [c.textContent, c.scrollWidth <= c.clientWidth]), ["--site public", true]);
    check("the source is left alone", deck.file("parts/plan.html"), before);
    check("and it warns", said, (t) => /will overwrite it/.test(t ?? ""));
    await deck.shot("5-generated");
  }
  await deck.close();
}
});

// ---- an ordinary page keeps working as before ------------------------------------
await section("page", async () => {
  const site = await open("static-site", { port: 4614 });
  const { page } = site;
  await browser.toggle(page);
  check("a normal page is not taken for a deck", await page.locator("#froede-ui .strip").count(), 0);
  const h1 = page.locator("css:light=h1").first();
  const box = await h1.boundingBox();
  await h1.click({ position: { x: 20, y: 10 } });
  check("a click selects", await page.locator("css:light=h1.froede-selected").count(), 1);
  check("and leaves the cursor in the text, ready to type", await page.locator("css:light=h1[contenteditable]").count(), 1);
  const bar = await page.locator("#froede-ui .bar").boundingBox();
  check("a small bar floats by it without covering it", bar.y + bar.height <= box.y || bar.y >= box.y + box.height, true);
  check("and stays inside the window", [bar.x >= 0, bar.x + bar.width <= 1600, bar.y >= 0], [true, true, true]);
  check("the big panel is not open until asked", await page.locator("#froede-ui .panel").count(), 0);
  await page.locator('#froede-ui button[aria-label="More options"]').click();
  const panel = await page.locator("#froede-ui .panel").boundingBox();
  check("the panel opens beside what is selected", [panel.x >= box.x + box.width || panel.x + panel.width <= box.x || panel.y >= box.y + box.height, panel.x >= 0], [true, true]);
  await page.locator('#froede-ui button[aria-label="More options"]').click();
  check("and closes with the same button", await page.locator("#froede-ui .panel").count(), 0);
  await site.shot("6-page");
  await site.drag({ x: box.x + 20, y: box.y + 10 }, 30, 20);
  await eventually("moving is saved", () => site.file(), (s) => /<h1[^>]*translate: 30px 20px/.test(s));
  await page.keyboard.press("Control+z");
  await site.said("undid");
  check("undo shows on the page", await h1.evaluate((h) => h.style.translate), "");
  check("and edit mode goes on", await page.evaluate(() => sessionStorage.getItem("froede-resume") !== null), true);
  await site.close();
});

// ---- links, drawings and class transforms on an ordinary page -----------------------
await section("links", async () => {
  const html = `<!doctype html><html><body style="margin:0;height:3000px">
<a href="/elsewhere.html"><svg width="80" height="80" viewBox="0 0 10 10"><circle id="dot" cx="5" cy="5" r="5"/></svg></a>
<div class="mid"><p>Right <a href="/elsewhere.html">in the middle</a> of it.</p></div>
<style>.mid { position: absolute; left: 50%; top: 300px; width: 300px; padding: 20px; transform: translate(-50%, -50%) rotate(0deg); }</style>
</body></html>
`;
  const site = await open("links", { port: 4615, files: { "index.html": html } });
  const { page } = site;
  await browser.toggle(page);
  await page.locator("css:light=#dot").click();
  check("a drawing inside a link selects, and does not navigate", [new URL(page.url()).pathname, await page.locator("css:light=svg.froede-selected").count()], ["/", 1]);

  const block = page.locator("css:light=.mid");
  const from = await block.boundingBox();
  await page.mouse.click(from.x + 60, from.y + 6);
  await site.drag({ x: from.x + 60, y: from.y + 6 }, 40, 25);
  const to = await block.boundingBox();
  check("an element centred by its class moves without a jump", [Math.round(to.x - from.x), Math.round(to.y - from.y)], [40, 25]);
  await eventually("only translate is written", () => site.file().match(/<div[^>]*>/)[0], (tag) => tag.includes("translate: 40px 25px") && !tag.includes("transform:"));

  await page.locator("css:light=.mid a").dblclick();
  await page.keyboard.press("End");
  await page.keyboard.type(" Really.");
  await page.keyboard.press("Enter");
  await eventually("a sentence keeps its link", () => site.file(), (f) => f.includes('<p>Right <a href="/elsewhere.html">in the middle</a> of it. Really.</p>'));

  // A page scrolls with the wheel as always.
  await page.mouse.move(400, 500);
  await page.mouse.wheel(0, 300);
  await eventually("the page still scrolls", () => page.evaluate(() => scrollY), (y) => y > 200);
  await site.close();
});

// ---- React: the same page the vite plugin annotates ----------------------------------
await section("react", async () => {
  const jsx = `const items = ["One", "Two", "Three"];
export default function App() {
  return (
    <main>
      <h1>Hello <b>there</b></h1>
      <p style={{ fontSize: 20 }}>Plain words</p>
      <ul>
        {items.map((item) => (
          <li key={item} className="item">{item}</li>
        ))}
      </ul>
    </main>
  );
}
`;
  const li = (t) => `<li class="item" data-froede-loc="src/App.jsx:9:10">${t}</li>`;
  const html = `<!doctype html><html><body><main data-froede-loc="src/App.jsx:4:4"><h1 data-froede-loc="src/App.jsx:5:6">Hello <b data-froede-loc="src/App.jsx:5:16">there</b></h1><p data-froede-loc="src/App.jsx:6:6" style="font-size: 20px">Plain words</p><ul data-froede-loc="src/App.jsx:7:6">${li("One")}${li("Two")}${li("Three")}</ul></main></body></html>`;
  const app = await open("react", { port: 4616, files: { "index.html": html, "src/App.jsx": jsx } });
  const { page } = app;
  const source = () => app.file("src/App.jsx");
  await browser.toggle(page);

  await page.locator("css:light=p").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Better words");
  await page.keyboard.press("Enter");
  await eventually("text", source, (s) => s.includes(">Better words</p>"));
  await page.keyboard.press("Escape"); // the bar of the paragraph floats over the title
  const h1 = await page.locator("css:light=h1").boundingBox();
  await page.mouse.dblclick(h1.x + 10, h1.y + h1.height / 2); // double click: the word under the pointer
  await page.keyboard.type("Good morning");
  await page.keyboard.press("Enter");
  await eventually("a title with bold words", source, (s) => s.includes("<h1>Good morning <b>there</b></h1>"));

  await page.locator("css:light=p").click();
  await page.locator("#froede-ui .bar input[name=size]").fill("24");
  await page.keyboard.press("Enter");
  await eventually("a size written as a number", source, (s) => /fontSize: "?24(px")?/.test(s) && !s.includes("fontSize: 20"));
  await app.said("saved to");
  await page.keyboard.press("Control+z");
  await eventually("undo, with no reload of ours", source, (s) => s.includes("fontSize: 20") && s.includes("Better words"));

  await page.locator("css:light=p").click();
  await page.locator('#froede-ui button[aria-label="More options"]').click();
  check("black is a colour", await page.locator("#froede-ui .panel input[name=text]").getAttribute("class"), (c) => !c?.includes("none"));
  await page.locator('#froede-ui button[aria-label="More options"]').click();
  await page.locator("css:light=li").nth(1).click();
  await page.locator("#froede-ui .bar input[name=size]").fill("30");
  await page.keyboard.press("Enter");
  const dialog = page.locator("#froede-ui .confirm");
  check("a loop asks first", await dialog.locator("p").textContent(), (t) => /rendered 3 times/.test(t));
  await app.shot("7-loop");
  const untouched = source();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  check("and backing out changes nothing", [source() === untouched, await page.locator("css:light=li").nth(1).evaluate((e) => e.style.fontSize)], [true, ""]);
  await app.close();
});

// ---- slides one under another ----------------------------------------------------------
await section("scroll", async () => {
  const section = (n) => `<section class="slide"><h2>Part ${n}</h2></section>`;
  const html = `<!doctype html><html><head><style>body{margin:0}.slide{height:100vh;display:grid;place-items:center}</style></head><body>
${[1, 2, 3, 4].map(section).join("\n")}
</body></html>
`;
  const deck = await open("scroll", { port: 4617, files: { "index.html": html } });
  const { page } = deck;
  await browser.toggle(page);
  const rows = page.locator("#froede-ui .strip > ol > li");
  check("a scrolling deck is recognised", await rows.count(), 4);
  await rows.nth(2).click();
  await eventually("the list scrolls to the slide", () => page.evaluate(() => Math.round(scrollY / innerHeight)), 2);
  await eventually("and marks it", () => rows.nth(2).getAttribute("aria-current"), "true");
  await page.keyboard.press("Delete");
  await eventually("deleting works the same", () => [...deck.file().matchAll(/Part \d/g)].join(), "Part 1,Part 2,Part 4");
  await eventually("and the list follows", () => rows.count(), 3);
  await eventually("on the slide that took its place", () => rows.nth(2).getAttribute("aria-current", { timeout: 500 }).catch(() => null), "true");
  await deck.close();
});

// ---- a companion from before slides existed ---------------------------------------------
await section("old", async () => {
  const { WebSocketServer } = createRequire(path.join(repo, "packages/companion/package.json"))("ws");
  const old = new WebSocketServer({ host: "127.0.0.1", port: 4618 });
  old.on("connection", (ws) =>
    ws.on("message", () =>
      ws.send(JSON.stringify({ type: "write-result", requestId: "", ok: false, error: "malformed message" })),
    ),
  );
  const copy = tempCopy(path.join(repo, "examples", "slides"));
  const server = await serveFolder(copy.dir);
  await browser.pair({ port: 4618, token: "x".repeat(48) });
  const page = await browser.context.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/`);
  await browser.toggle(page);
  const toast = page.locator("#froede-ui .toast", { hasText: "older than this extension" });
  await toast.waitFor({ timeout: 4000 }).catch(() => {});
  check("an old companion is explained at once", await toast.count(), 1);
  await page.close();
  old.close();
  for (const client of old.clients) client.terminate();
  server.close();
  copy.remove();
});

await browser.close();
for (const e of errors) console.log("page error:", e);
if (failures.length || errors.length) {
  console.log(`\n${failures.length} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`slides e2e: PASS (${checks} checks)`);
