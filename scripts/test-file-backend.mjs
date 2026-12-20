// The loose-file engine, on its own: the same script the service worker runs,
// with a pretend file handle (the real picker cannot be driven without a
// window). Checks what must hold whatever the handle is: edits land in the
// right place, undo and redo, and nothing is ever written over a file that
// changed underneath, over a page that is not the chosen file, or without
// permission.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "..", "packages", "extension", "dist");
const context = vm.createContext({ console, URL });
vm.runInContext(readFileSync(path.join(dist, "shared.js"), "utf8"), context);
vm.runInContext(readFileSync(path.join(dist, "file-backend.js"), "utf8"), context);
const backend = vm.runInContext("froedeFileBackend", context);
const shared = vm.runInContext("froedeShared", context);

let checks = 0;
const failures = [];
function check(name, actual, expected) {
  checks++;
  const ok = typeof expected === "function" ? expected(actual) : JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures.push(name);
    console.log(`FAIL ${name}\n     got ${JSON.stringify(actual)?.slice(0, 400)}`);
  }
}

const PAGE = `<!doctype html>
<html>
<head><title>t</title></head>
<body>
  <h1>Hello world</h1>
  <p>First <b>bold</b> words</p>
  <img src="a.png" alt="x">
</body>
</html>
`;
const URL_A = "file:///C:/site/index.html";

/** A file in memory with the handle surface the engine uses. */
function fakeHandle(text, { permission = "granted" } = {}) {
  const handle = {
    name: "index.html",
    text,
    permission,
    writes: 0,
    async getFile() {
      return { text: async () => handle.text };
    },
    async createWritable() {
      let pending = "";
      return {
        write: async (data) => void (pending += data),
        close: async () => {
          handle.text = pending;
          handle.writes++;
        },
      };
    },
    queryPermission: async () => handle.permission,
  };
  return handle;
}
const memoryStore = () => {
  const map = new Map();
  return { get: async (k) => map.get(k), set: async (k, v) => void map.set(k, v), map };
};
const target = (domPath) => ({ kind: "static-html", urlPath: "/index.html", domPath });
const body = [1]; // <html> > body
const h1 = [1, 0];
const fp = shared.pageFingerprint(PAGE);

// Nothing chosen yet.
{
  const engine = backend.create(memoryStore());
  const answer = await engine.info(URL_A, fp);
  check("with no file chosen it says to choose one", [answer.ok, answer.needsFile], [false, true]);
  const write = await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Hello world", newText: "Hi" });
  check("and never writes", [write.ok, write.needsFile], [false, true]);
}

// The ordinary path.
{
  const store = memoryStore();
  const engine = backend.create(store);
  const handle = fakeHandle(PAGE);
  await engine.adopt(URL_A, handle);
  const info = await engine.info(`${URL_A}?x=1#top`, fp);
  check("a chosen file that is the open page is accepted", [info.ok, info.mode, info.file], [true, "file", "index.html"]);

  const started = performance.now();
  const edit = await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Hello world", newText: "Hi there & you" });
  const ms = performance.now() - started;
  check("a text edit is written", [edit.ok, handle.text], [true, PAGE.replace("Hello world", "Hi there &amp; you")]);
  check("with undo available", [edit.undoDepth, edit.redoDepth], [1, 0]);
  console.log(`   one text edit through the engine: ${ms.toFixed(1)} ms (in-memory file)`);

  const style = await engine.write(URL_A, { type: "write-style", target: target(h1), previousStyle: {}, style: { color: "#ff0000", textAlign: "center" } });
  check("a style edit adds style=\"\" and keeps the rest", [style.ok, /<h1 style="color: #ff0000; text-align: center;">Hi there/.test(handle.text)], [true, true]);

  const dup = await engine.write(URL_A, { type: "duplicate-element", target: target([1, 1]), previousTag: "p" });
  check("a duplicate lands right after, with the same indentation", [dup.ok, handle.text.includes("  <p>First <b>bold</b> words</p>\n  <p>First <b>bold</b> words</p>\n")], [true, true]);
  const del = await engine.write(URL_A, { type: "delete-element", target: target([1, 2]), previousTag: "p" });
  check("a delete removes the line", [del.ok, (handle.text.match(/<p>/g) ?? []).length], [true, 1]);

  const wrongTag = await engine.write(URL_A, { type: "delete-element", target: target([1, 1]), previousTag: "div" });
  check("a stale tag is refused and writes nothing", [wrongTag.ok, /mismatch/.test(wrongTag.error)], [false, true]);

  const writesBefore = handle.writes;
  const evil = await engine.write(URL_A, { type: "write-attr", target: target([1, 2]), name: "src", previousValue: "a.png", newValue: "javascript:alert(1)" });
  check("a javascript: address is refused like with the companion", [evil.ok, handle.writes], [false, writesBefore]);
  const badKey = await engine.write(URL_A, { type: "write-style", target: target(h1), previousStyle: {}, style: { position: "fixed" } });
  check("a style outside the allowlist is refused", [badKey.ok, handle.writes], [false, writesBefore]);
  const slide = await engine.write(URL_A, { type: "slide-op", op: "delete", urlPath: "/", containerPath: [1], slides: [0], index: 0, expect: { tag: "p", id: "", heading: "" } });
  check("slides ask for the companion", [slide.ok, /companion/.test(slide.error)], [false, true]);
  const react = await engine.write(URL_A, { type: "write-text", target: { kind: "react", file: "a.tsx", line: 1, column: 0 }, previousText: "a", newText: "b" });
  check("a React target is refused", react.ok, false);

  // undo / redo walk back through everything, exactly.
  let undone = 0;
  while ((await engine.undo(URL_A)).ok) undone++;
  check("undo goes all the way back", [undone, handle.text], [4, PAGE]);
  const none = await engine.undo(URL_A);
  check("and says when there is nothing left", [none.ok, none.error], [false, "nothing to undo"]);
  const redo = await engine.redo(URL_A);
  check("redo puts the first edit back", [redo.ok, handle.text.includes("Hi there &amp; you")], [true, true]);
  check("a new edit drops the redo branch", (await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Hi there & you", newText: "Again" })).redoDepth, 0);

  // The history survives the worker being unloaded: a new engine over the same store.
  const reborn = backend.create(store);
  const info2 = await reborn.info(URL_A, shared.pageFingerprint(handle.text));
  check("after a restart the same file and its history are still there", [info2.ok, info2.undoDepth], [true, 2]);
  check("and undo still works", (await reborn.undo(URL_A)).ok, true);
}

// The file changes underneath.
{
  const engine = backend.create(memoryStore());
  const handle = fakeHandle(PAGE);
  await engine.adopt(URL_A, handle);
  await engine.info(URL_A, fp);
  handle.text = PAGE.replace("Hello world", "Edited by hand");
  const before = handle.text;
  const refused = await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Hello world", newText: "Mine" });
  check("a file changed by hand is never overwritten", [refused.ok, refused.changed, handle.text], [false, true, before]);
  const again = await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Edited by hand", newText: "Mine" });
  check("and nothing is written until the page is read again", [again.ok, again.changed, handle.text], [false, true, before]);
  const resync = await engine.info(URL_A, shared.pageFingerprint(handle.text));
  check("reading it again starts from what is on disk", resync.ok, true);
  check("then editing works", (await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Edited by hand", newText: "Mine" })).ok, true);

  handle.text += "<!-- extra -->";
  const undoRefused = await engine.undo(URL_A);
  check("undo will not throw away a hand edit either", [undoRefused.ok, undoRefused.changed], [false, true]);
}

// Another file.
{
  const engine = backend.create(memoryStore());
  const handle = fakeHandle(PAGE.replace("Hello world", "Another page"));
  await engine.adopt(URL_A, handle);
  const answer = await engine.info(URL_A, fp);
  check("a different file is rejected and says so", [answer.ok, answer.wrongFile, /not what this page shows/.test(answer.error)], [false, true, true]);
  const write = await engine.write(URL_A, { type: "write-text", target: target(h1), previousText: "Another page", newText: "Hi" });
  check("and nothing is written into it", [write.ok, handle.writes], [false, 0]);
}

// Permission forgotten by the browser.
{
  const engine = backend.create(memoryStore());
  const handle = fakeHandle(PAGE, { permission: "prompt" });
  await engine.adopt(URL_A, handle);
  const answer = await engine.info(URL_A, fp);
  check("when Chrome forgot the permission it asks to allow again", [answer.ok, answer.needsPermission], [false, true]);
  handle.permission = "granted";
  check("and after allowing, it carries on", (await engine.info(URL_A, fp)).ok, true);
  const status = await engine.status(URL_A);
  check("status tells the popup what is chosen", [status.chosen, status.name, status.permission], [true, "index.html", "granted"]);
}

// Fingerprints agree on the page, whatever the markup around it.
{
  check("the same page, reformatted, is the same page", shared.pageFingerprint(PAGE) === shared.pageFingerprint(PAGE.replace(/\n  /g, "\n      ")), true);
  check("a changed word is not", shared.pageFingerprint(PAGE) === shared.pageFingerprint(PAGE.replace("bold", "bald")), false);
  check("an extra element is not", shared.pageFingerprint(PAGE) === shared.pageFingerprint(PAGE.replace("<img", "<hr><img")), false);
}

if (failures.length) {
  console.log(`${failures.length} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`PASS (file backend): ${checks} checks`);
