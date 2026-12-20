// Checks for everything that rewrites a deck on disk: reorder, duplicate,
// delete, rich text, and saving at the source of a generated page. No server
// and no browser; every case runs on a throwaway copy.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) =>
  import(pathToFileURL(path.join(repo, "packages", "companion", "dist", rel)).href);
const { applySlideOp } = await load("targets/slides.js");
const { applyStaticContentEdit, applyStaticStyleEdit, applyStaticTextEdit } =
  await load("targets/staticHtml.js");
const { applyReactContentEdit, applyReactStyleEdit, applyReactTextEdit } =
  await load("targets/reactSource.js");
const { findGenerator, saveAtSource } = await load("origin.js");
const { history } = await load("history.js");
const { sameCssValue, patchStyleAttr } = await import(
  pathToFileURL(path.join(repo, "packages", "html-edit", "dist", "index.js")).href
);

let failures = 0;
function check(name, condition, detail = "") {
  if (condition) return;
  failures++;
  console.error(`FAIL: ${name}${detail ? " - " + detail : ""}`);
}
async function refuses(name, promise, pattern) {
  try {
    await promise;
    check(name, false, "it was accepted");
  } catch (err) {
    check(name, pattern.test(err.message), err.message);
  }
}

const temp = [];
function folder(files = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "froede-slides-"));
  temp.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const read = (dir, name = "index.html") => readFileSync(path.join(dir, name), "utf8");
const titles = (html) =>
  [...html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));

// --- slide operations on the example deck ---------------------------------
const deck = () => {
  const dir = folder();
  cpSync(path.join(repo, "examples", "slides"), dir, { recursive: true });
  return dir;
};
const ALL = [0, 1, 2, 3, 4, 5];
const op = (root, extra) =>
  applySlideOp({ root, urlPath: "/", containerPath: [1, 0], slides: ALL, ...extra });
const COVER = { tag: "section", id: "", heading: "The city is quieter after ten." };
const WHY = { tag: "section", id: "why", heading: "People come for the stories." };
const ROUTE = { tag: "section", id: "route", heading: "Four stops, two hours." };
const NUMBER = { tag: "section", id: "", heading: "12 people" };
const before = titles(read(path.join(repo, "examples", "slides")));

{
  const dir = deck();
  const original = read(dir);
  await op(dir, { op: "move", index: 2, to: 1, expect: ROUTE });
  const moved = read(dir);
  check(
    "move puts the slide where asked",
    titles(moved).join("|") === [0, 2, 1, 3, 4, 5].map((i) => before[i]).join("|"),
    titles(moved).join("|"),
  );
  check(
    "the comment above a slide travels with it",
    /<!-- the route, stop by stop -->\s*<section class="slide route" id="route">/.test(moved) &&
      moved.indexOf("the route, stop by stop") < moved.indexOf("why people sign up"),
  );
  check(
    "a move loses nothing and adds nothing",
    [...moved].sort().join("") === [...original].sort().join(""),
  );
  await op(dir, { op: "move", index: 1, to: 2, expect: ROUTE });
  check("moving it back restores the file byte for byte", read(dir) === original);
}
{
  const dir = deck();
  await op(dir, { op: "move", index: 0, to: 5, activeClass: "active", expect: COVER });
  const html = read(dir);
  check(
    "the hard-coded visible slide stays on the first one",
    /<section class="slide active" id="why">/.test(html) &&
      (html.match(/class="slide[^"]*\bactive\b/g) ?? []).length === 1,
    html.match(/<section[^>]*>/g).join(" "),
  );
  check("the moved slide keeps its other classes", html.includes('class="slide dark cover"'));
}
{
  const dir = deck();
  await op(dir, { op: "delete", index: 0, activeClass: "active", expect: COVER });
  const html = read(dir);
  check("delete removes one slide and its comment", titles(html).length === 5 && !html.includes("opening:"));
  check("deleting the first slide hands over the visible mark", /class="slide active" id="why"/.test(html));
  check("delete leaves no hole behind", !/\n[ \t]*\n[ \t]*\n/.test(html));
}
{
  const dir = deck();
  await op(dir, { op: "duplicate", index: 2, activeClass: "active", expect: ROUTE });
  const html = read(dir);
  check("duplicate puts the copy right after", titles(html)[3] === titles(html)[2] && titles(html).length === 7);
  check("the copy has an id of its own", html.includes('id="route"') && html.includes('id="route-copy"'));
  check("the copy does not repeat the comment", html.split("the route, stop by stop").length === 2);
  await applySlideOp({
    root: dir, urlPath: "/", containerPath: [1, 0], slides: [...ALL, 6],
    op: "duplicate", index: 2, expect: ROUTE,
  });
  check("a second copy does not collide with the first", read(dir).includes('id="route-copy2"'));
}
{
  const dir = deck();
  await op(dir, { op: "duplicate", index: 0, activeClass: "active", expect: COVER });
  check(
    "a copy of the visible slide is not visible too",
    (read(dir).match(/class="slide[^"]*\bactive\b/g) ?? []).length === 1,
  );
}
{
  const dir = folder({
    "index.html": `<html><head><style>#hero h1 { color: red }</style></head><body><main>
  <section id="hero"><h1>A</h1><svg><linearGradient id="g"/><rect fill="url(#g)"/></svg><label for="n">x</label><input id="n"></section>
  <hr>
  <section><h1>B</h1></section> <!-- end of B -->
  <section><h1>C</h1></section>
</main></body></html>`,
  });
  const at = { root: dir, urlPath: "/", containerPath: [1, 0] };
  await applySlideOp({ ...at, slides: [0, 2, 3], op: "duplicate", index: 0, expect: { tag: "section", id: "hero", heading: "A" } });
  const html = read(dir);
  check("an id the CSS selects on is kept", (html.match(/id="hero"/g) ?? []).length === 2);
  check(
    "references inside the copy follow its new ids",
    html.includes('id="g-copy"') && html.includes("url(#g-copy)") &&
      html.includes('for="n-copy"') && html.includes('id="n-copy"'),
    html,
  );
  await applySlideOp({ ...at, slides: [0, 1, 3, 4], op: "move", index: 3, to: 2, expect: { tag: "section", id: "", heading: "C" } });
  const after = read(dir);
  check(
    "what is not a slide stays put, and a same-line comment sticks to its slide",
    /<hr>\s*<section><h1>C<\/h1><\/section>\s*<section><h1>B<\/h1><\/section> <!-- end of B -->/.test(after),
    after,
  );
}
{
  const dir = folder({ "index.html": "<body><section><h2>A</h2></section><section><h2>B</h2></section></body>" });
  await applySlideOp({ root: dir, urlPath: "/", containerPath: [1], slides: [0, 1], op: "move", index: 1, to: 0, expect: { tag: "section", id: "", heading: "B" } });
  check("works on one-line markup", read(dir) === "<body><section><h2>B</h2></section><section><h2>A</h2></section></body>", read(dir));
}
{
  const dir = deck();
  const original = read(dir);
  await refuses("a stale page cannot delete another slide", op(dir, { op: "delete", index: 3, expect: WHY }), /reload the page/);
  await refuses("a changed heading is noticed", op(dir, { op: "delete", index: 3, expect: { ...NUMBER, heading: "14 people" } }), /reload the page/);
  await refuses("positions past the end are refused", op(dir, { op: "move", index: 1, to: 9, expect: WHY }), /no such position/);
  await refuses("unordered slides are refused", applySlideOp({ root: dir, urlPath: "/", containerPath: [1, 0], slides: [1, 0], op: "delete", index: 0, expect: WHY }), /reload the page/);
  check("a refused operation writes nothing", read(dir) === original);
  const one = folder({ "index.html": "<body><section>only</section></body>" });
  await refuses("the last slide cannot be deleted", applySlideOp({ root: one, urlPath: "/", containerPath: [1], slides: [0], op: "delete", index: 0, expect: { tag: "section", id: "", heading: "" } }), /at least one/);
  await refuses("a deck outside the root is out of reach", applySlideOp({ root: dir, urlPath: "/../x.html", containerPath: [1, 0], slides: ALL, op: "delete", index: 0, expect: COVER }), /outside|not found/);
}
{
  const dir = deck();
  const crlf = read(dir).replace(/\r?\n/g, "\r\n");
  writeFileSync(path.join(dir, "index.html"), crlf);
  history.begin();
  await op(dir, { op: "move", index: 4, to: 1, expect: { tag: "section", id: "price", heading: "18 euros, chocolate included." } });
  history.commit("move slide");
  check("Windows line endings survive", !/[^\r]\n/.test(read(dir)));
  await history.undo();
  check("undo puts the deck back byte for byte", read(dir) === crlf);
  await history.redo();
  check("redo moves it again", titles(read(dir))[1] === before[4]);
}

// --- text with inline tags -------------------------------------------------
{
  const html = '<body><h1 class="t">Four&nbsp;stops, <span class="lit">two <i>hours</i></span><!-- sic --> &amp; a half.</h1></body>';
  const dir = folder({ "index.html": html });
  const at = { root: dir, urlPath: "/", domPath: [1, 0], previousText: "Four\u00a0stops, two hours & a half.", nodeCount: 3 };
  const rest = [{ text: "two ", keep: 1 }, { open: 1 }, { text: "hours", keep: 2 }, { close: 1 }, { close: 0 }, { open: 2 }, { close: 2 }];
  await applyStaticContentEdit({ ...at, tokens: [{ text: "Five <stops>, " }, { open: 0 }, ...rest, { text: " & a half.", keep: 3 }] });
  check(
    "only the edited piece is rewritten, tags and entities are copied",
    read(dir) === '<body><h1 class="t">Five &lt;stops&gt;, <span class="lit">two <i>hours</i></span><!-- sic --> &amp; a half.</h1></body>',
    read(dir),
  );
  await applyStaticContentEdit({ ...at, previousText: "Five <stops>, two hours & a half.", tokens: [{ text: "Plain." }] });
  check("an inline tag can be dropped on purpose", read(dir) === '<body><h1 class="t">Plain.</h1></body>', read(dir));
  await refuses("stale text is refused", applyStaticContentEdit({ ...at, tokens: [{ text: "x" }] }), /mismatch/);
  const dir2 = folder({ "index.html": html });
  await refuses("unbalanced tags are refused", applyStaticContentEdit({ ...at, root: dir2, tokens: [{ open: 0 }] }), /could not match/);
  await refuses("a tag cannot be repeated", applyStaticContentEdit({ ...at, root: dir2, tokens: [{ open: 0 }, { close: 0 }, { open: 0 }, { close: 0 }] }), /could not match/);
}
{
  const jsx = `export const A = () => (
  <h1 className="t">
    Ship it <b>today</b>, not {"later"}
  </h1>
);
export const B = ({ n }) => <p>Hi <b>{n}</b> there</p>;
export const C = () => (
  <p style={{ fontSize: 20, color: "#ff0000" }}>
    One line
  </p>
);
`;
  const dir = folder({ "A.jsx": jsx });
  await applyReactContentEdit({
    root: dir, file: "A.jsx", line: 2, column: 2, previousText: "Ship it today, not later", nodeCount: 1,
    tokens: [{ text: "Ship {it} " }, { open: 0 }, { text: "today", keep: 1 }, { close: 0 }, { text: ", not later", keep: 2 }],
  });
  check(
    "React: rich text keeps its tags, its layout and escapes braces",
    read(dir, "A.jsx").includes('    {"Ship {it} "}<b>today</b>, not {"later"}\n  </h1>'),
    read(dir, "A.jsx"),
  );
  await refuses("React: an {expression} inside is refused", applyReactContentEdit({
    root: dir, file: "A.jsx", line: 6, column: 28, previousText: "Hi Ann there", nodeCount: 1, tokens: [{ text: "x" }],
  }), /edit it by hand/);
  await applyReactTextEdit({ root: dir, file: "A.jsx", line: 8, column: 2, previousText: "One line", newText: "Two lines" });
  check("React: a text edit keeps the indentation", read(dir, "A.jsx").includes('}}>\n    Two lines\n  </p>'), read(dir, "A.jsx"));
  await applyReactStyleEdit({
    root: dir, file: "A.jsx", line: 8, column: 2,
    previousStyle: { fontSize: "20px", color: "rgb(255, 0, 0)" }, style: { fontSize: "24px", color: "#00ff00" },
  });
  check("React: a numeric size and a repeated colour change go through", read(dir, "A.jsx").includes('{{ fontSize: "24px", color: "#00ff00" }}'), read(dir, "A.jsx"));
}

// --- styles ----------------------------------------------------------------
check("a colour is the same in hex and in rgb()", sameCssValue("color", "#F00", "rgb(255, 0, 0)"));
check("different colours are still different", !sameCssValue("color", "#f00", "rgb(254, 0, 0)"));
check("a dropped zero axis is the same translate", sameCssValue("translate", "10px 0px", "10px"));
check("10px is not 1px", !sameCssValue("width", "10px", "1px") && !sameCssValue("width", "100px", "1px"));
check("leading zeros do not matter", sameCssValue("width", ".5px", "0.50px"));
check(
  "patching a style leaves the other declarations alone",
  patchStyleAttr("--fromX:2;background:url(data:image/png;base64,AA==);width:3px", { width: "4px", color: "#000000" }) ===
    "--fromX:2;background:url(data:image/png;base64,AA==);width:4px; color: #000000;",
  patchStyleAttr("--fromX:2;background:url(data:image/png;base64,AA==);width:3px", { width: "4px", color: "#000000" }),
);

// --- generated pages --------------------------------------------------------
{
  const root = folder();
  cpSync(path.join(repo, "examples", "slides-built"), root, { recursive: true });
  const page = path.join(root, "public", "index.html");
  const generator = await findGenerator(root, page, read(root, "public/index.html"));
  check("the script that writes the page is found", generator?.name === "build.mjs" && generator.script !== null);

  const site = path.join(root, "public");
  const edit = async (run, minContext) => {
    history.begin();
    await run();
    const [change] = history.current();
    const saved = await saveAtSource({ root, absFile: page, before: change.before, after: change.after, generator, minContext });
    history.commit("edit");
    return saved.map((f) => path.relative(root, f).replaceAll("\\", "/"));
  };
  const at = { root: site, urlPath: "/" };
  const saved = await edit(() =>
    applyStaticTextEdit({ ...at, domPath: [1, 0, 0, 0], previousText: "A deck made of parts", newText: "A deck with a memory" }),
  );
  check("a text edit also lands in the part it came from", saved.join() === "parts/cover.html" && read(root, "parts/cover.html").includes("<h2>A deck with a memory</h2>"), saved.join());
  const styled = await edit(() =>
    applyStaticStyleEdit({ ...at, domPath: [1, 0, 2, 0], previousStyle: {}, style: { translate: "40px -12px" } }),
  );
  check("a move also lands in its part", styled.join() === "parts/thanks.html", styled.join());
  const edited = read(root, "public/index.html");
  execFileSync(process.execPath, [path.join(root, "build.mjs")]);
  check("building again loses nothing", read(root, "public/index.html") === edited);

  const inScript = await edit(() =>
    applyStaticTextEdit({ ...at, domPath: [1, 0, 3, 0], previousText: "Written inside the script", newText: "Still inside the script" }),
  );
  check("plain words reach markup kept inside the script", inScript.join() === "build.mjs" && read(root, "build.mjs").includes("<h2>Still inside the script</h2>"), inScript.join());
  const script = read(root, "build.mjs");
  const quoted = await edit(() =>
    applyStaticTextEdit({ ...at, domPath: [1, 0, 3, 0], previousText: "Still inside the script", newText: "A `quote` and ${more}" }),
  );
  check("text that would break the script is kept out of it", quoted.length === 0 && read(root, "build.mjs") === script);

  const part = read(root, "parts/thanks.html");
  const removed = await edit(
    () => applySlideOp({ ...at, containerPath: [1, 0], slides: [0, 1, 2, 3], op: "delete", index: 2, expect: { tag: "section", id: "", heading: "Thanks" } }),
    160,
  );
  check("deleting a slide never empties the file of a part", removed.length === 0 && read(root, "parts/thanks.html") === part);
  const ambiguous = folder({
    "build.mjs": 'import fs from "node:fs"; fs.writeFileSync("out.html", "");',
    "a.html": "<section><p>Same words here, in two places at once.</p></section>",
    "b.html": "<section><p>Same words here, in two places at once.</p></section>",
    "out.html": "<body><section><p>Same words here, in two places at once.</p></section></body>",
  });
  const gen2 = await findGenerator(ambiguous, path.join(ambiguous, "out.html"), "");
  const text = read(ambiguous, "out.html");
  const none = await saveAtSource({ root: ambiguous, absFile: path.join(ambiguous, "out.html"), before: text, after: text.replace("words", "lines"), generator: gen2 });
  check("two identical sources are a guess, so neither is touched", gen2 !== null && none.length === 0 && read(ambiguous, "a.html") === read(ambiguous, "b.html"));
}
{
  const root = folder({
    "server.js": 'const http = require("http"); fs.readFile("index.html", (e, d) => res.end(d)); fs.writeFileSync("log.txt", "index.html");',
    "index.html": "<!-- hand written --><body></body>",
  });
  const none = await findGenerator(root, path.join(root, "index.html"), read(root));
  check("a server that only reads the page is not its generator", none === null, JSON.stringify(none));
  // Started inside the output folder: the script is next door, so it can only be named.
  const beside = folder({
    "talk/index.html": "<body></body>",
    "talk-sources/build.mjs": 'const OUT = "../talk/index.html"; fs.writeFileSync(OUT, "");',
    "other/build.mjs": 'fs.writeFileSync("../talk/index.html", "");',
  });
  const talk = path.join(beside, "talk");
  const near = await findGenerator(talk, path.join(talk, "index.html"), "");
  check("a script next door is named, not reached", near?.name === "build.mjs" && near.script === null && near.startIn === beside, JSON.stringify(near));
  const own = folder({
    "talk/index.html": "<body></body>",
    "talk-sources/build.mjs": 'fs.writeFileSync("index.html", "");',
    "other/build.mjs": 'fs.writeFileSync("../talk/index.html", "");',
  });
  const foreign = await findGenerator(path.join(own, "talk"), path.join(own, "talk", "index.html"), "");
  check("a neighbour writing its own index.html is not, and unrelated folders are not read", foreign === null, JSON.stringify(foreign));
  const marked = folder({ "index.html": "" });
  const g = await findGenerator(marked, path.join(marked, "index.html"), "<body><!-- Generated by tools/make-deck.py, do not edit --></body>");
  check("a note in the page names a script that is elsewhere", g?.name === "make-deck.py" && g.script === null, JSON.stringify(g));
}

for (const dir of temp) rmSync(dir, { recursive: true, force: true });
if (failures > 0) process.exit(1);
console.log(
  "PASS (slides): move / duplicate / delete (comments travel, visible mark stays first, fresh ids, CRLF, stale page refused, undo and redo) + rich text (static and React) + style patching and comparison + generated pages (found, saved at the source, rebuild keeps it, ambiguous or unsafe refused)",
);
