// Shared harness for the browser checks: a real Chromium with the froede
// extension loaded, a real companion, and a tiny static server on localhost.
// Everything runs headless and muted, on a throwaway copy of the fixture.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.join(here, "..");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
};

/** Serves a folder the way a plain static dev server does. */
export function serveFolder(dir) {
  const server = http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (rel.endsWith("/")) rel += "index.html";
    const file = path.join(dir, rel);
    if (!file.startsWith(dir) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ port: server.address().port, close: () => server.close() }),
    );
  });
}

export async function startCompanion(cwd, port, args = []) {
  const token = "e2e" + "2".repeat(45);
  writeFileSync(path.join(cwd, ".froede-token"), token + "\n");
  const cli = path.join(repo, "packages", "companion", "dist", "cli.js");
  const child = spawn(process.execPath, [cli, "--port", String(port), ...args], {
    cwd,
    env: { ...process.env, FROEDE_EXTENSION_ID: "*" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("companion did not start")), 8000);
    const onData = (chunk) => {
      output += chunk;
      if (output.includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => reject(new Error(`companion exited (${code}): ${output}`)));
  });
  return {
    port,
    token,
    output: () => output,
    /** Resolves once it is gone: until then Windows keeps its folder locked. */
    close: () =>
      new Promise((resolve) => {
        child.removeAllListeners("exit");
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill();
      }),
  };
}

/**
 * Windows frees a folder some time after the process that used it is gone, so
 * what cannot be deleted now is left for the next run to clean up.
 */
function removeIfFree(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // still in use
  }
}

function removeLeftovers() {
  for (const name of readdirSync(os.tmpdir())) {
    if (!/^froede-profile-\w{6}$/.test(name)) continue;
    const dir = path.join(os.tmpdir(), name);
    try {
      // A recent one may belong to another run going on right now.
      if (Date.now() - statSync(dir).mtimeMs > 10 * 60_000) removeIfFree(dir);
    } catch {
      // gone already
    }
  }
}

/**
 * Launches Chromium with the extension. playwright-core does not download a
 * browser: it uses the one `npx playwright install chromium` left behind, or
 * whatever FROEDE_CHROMIUM points at.
 */
export async function launch({ extension, viewport = { width: 1600, height: 900 }, locale = "en-US" } = {}) {
  const { chromium } = await import("playwright-core");
  const ext = extension ?? path.join(repo, "packages", "extension", "dist");
  removeLeftovers();
  const profile = mkdtempSync(path.join(os.tmpdir(), "froede-profile-"));
  const executablePath = process.env.FROEDE_CHROMIUM || undefined;
  const context = await chromium.launchPersistentContext(profile, {
    ...(executablePath ? { executablePath } : { channel: "chromium" }),
    headless: true,
    viewport,
    locale,
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      "--mute-audio",
    ],
  });
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return {
    context,
    worker,
    async pair({ port, token }) {
      await worker.evaluate((s) => chrome.storage.local.set(s), { port, token });
    },
    /** Same message the popup button sends, without needing the popup. */
    async toggle(page) {
      await page.bringToFront();
      return worker.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.active) ?? tabs[0];
        void url;
        return chrome.tabs.sendMessage(tab.id, { kind: "froede-toggle" });
      }, page.url());
    },
    async close() {
      // context.close() tears a profile down in order, which takes Chromium up
      // to half a minute on a busy machine. This one is thrown away anyway.
      const closed = new Promise((resolve) => context.once("close", resolve));
      const page = context.pages()[0] ?? (await context.newPage());
      const session = await context.newCDPSession(page);
      session.send("Browser.close").catch(() => {});
      await closed;
      removeIfFree(profile);
    },
  };
}

export function tempCopy(dir) {
  const dest = mkdtempSync(path.join(os.tmpdir(), "froede-fixture-"));
  cpSync(dir, dest, { recursive: true });
  return { dir: dest, remove: () => rmSync(dest, { recursive: true, force: true, maxRetries: 5 }) };
}
