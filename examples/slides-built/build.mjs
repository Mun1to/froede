// Puts the deck together: node build.mjs writes public/index.html.
import fs from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const out = path.join(here, "public", "index.html");
const parts = ["cover", "plan", "thanks"];
const slides = parts.map((name) =>
  fs.readFileSync(path.join(here, "parts", `${name}.html`), "utf8").trimEnd(),
);

const extra = `  <section class="slide">
    <h2>Written inside the script</h2>
    <p>This one has no file of its own.</p>
  </section>`;

const shell = fs.readFileSync(path.join(here, "parts", "shell.html"), "utf8");
fs.writeFileSync(out, shell.replace("{{SLIDES}}", [...slides, extra].join("\n\n")));
console.log(`${slides.length + 1} slides`);
