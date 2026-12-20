import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "..", "dist");

// The extension has no bundler for its own code (tsc writes plain scripts),
// but the two packages it shares with the companion are modules with
// dependencies. They are bundled once into a script that defines
// `froedeShared`, and the service worker loads it with importScripts.
await build({
  input: path.join(here, "shared-entry.mjs"),
  output: { file: path.join(dist, "shared.js"), format: "iife", name: "froedeShared", minify: true },
  logLevel: "warn",
});
console.log("bundled shared.js");

// The same fingerprint maths, alone and tiny, for the content script.
await build({
  input: path.join(here, "fingerprint-entry.mjs"),
  output: { file: path.join(dist, "fingerprint.js"), format: "iife", name: "froedeFingerprint", minify: true },
  logLevel: "warn",
});
console.log("bundled fingerprint.js");
