import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import {
  ClientMessage,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  type EditTarget,
  type ServerMessage,
} from "froede-protocol";
import { FroedeError, publicErrorMessage } from "./errors.js";
import {
  createPairingPrompt,
  extensionIdFromOrigin,
  loadApprovedExtensions,
} from "./extensions.js";
import { history } from "./history.js";
import { findGenerator, saveAtSource } from "./origin.js";
import {
  applyReactAttrEdit,
  applyReactContentEdit,
  applyReactDelete,
  applyReactStyleEdit,
  applyReactTextEdit,
} from "./targets/reactSource.js";
import { applySlideOp } from "./targets/slides.js";
import {
  applyStaticAttrEdit,
  applyStaticContentEdit,
  applyStaticDelete,
  applyStaticDuplicate,
  applyStaticStyleEdit,
  applyStaticTextEdit,
  locatePage,
} from "./targets/staticHtml.js";
import { tokensMatch } from "./token.js";

export const COMPANION_VERSION = "0.6.0";

/**
 * Close codes in the private 4000-4999 range. A rejection before the upgrade
 * is invisible to the browser (the WebSocket API hides the HTTP status by
 * spec), so the extension could only ever say "something failed" and would
 * guess the reason wrong. Closing *after* the upgrade carries a real code.
 */
export const CLOSE_EXTENSION_NOT_ALLOWED = 4403;
export const CLOSE_BAD_TOKEN = 4401;

/** Human-readable names for history entries, shown when undoing. */
const EDIT_LABELS: Record<string, string> = {
  "write-text": "text edit",
  "write-style": "style change",
  "write-attr": "attribute change",
  "delete-element": "delete",
  "duplicate-element": "duplicate",
  "write-content": "text edit",
  "slide-op": "slide change",
};

export interface CompanionServer {
  close(): Promise<void>;
  port: number;
}

export async function startServer(options: {
  root: string;
  /**
   * Folder the static pages are served from, when it is not the root itself.
   * Always inside the root: it says where a URL points, it never widens what
   * can be written.
   */
  site?: string;
  port: number;
  token: string;
  log?: (line: string) => void;
}): Promise<CompanionServer> {
  const log = options.log ?? (() => {});
  const siteRoot = options.site ?? options.root;
  const relativeToRoot = (file: string): string =>
    path.relative(options.root, file).split(path.sep).join("/");

  // The extension's stable ID in the Chrome Web Store. Locking the accepted
  // Origin to this exact ID means no other installed extension can reach the
  // companion - only froede can. When you load froede unpacked (development,
  // or before the Store listing is approved) Chrome derives a different ID
  // from the folder path, so point the companion at it with
  //   FROEDE_EXTENSION_ID=<your-unpacked-id>
  // (comma-separated list allowed, or "*" to trust any extension in local dev)
  // or just answer the pairing question the companion asks on first contact.
  const WEBSTORE_EXTENSION_ID = "clfpgnbnfgaabdoiadjfkhfhmnfemeba";
  const extraExtensionIds = (process.env.FROEDE_EXTENSION_ID ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  const trustAnyExtension = extraExtensionIds.includes("*");
  const approvedIds = new Set([
    WEBSTORE_EXTENSION_ID,
    ...extraExtensionIds.filter((id) => id !== "*"),
    ...(await loadApprovedExtensions()),
  ]);
  const offerPairing = createPairingPrompt({
    log,
    onApproved: (id) => approvedIds.add(id),
    port: options.port,
  });

  const httpServer = http.createServer((_req, res) => {
    res.writeHead(426).end("froede companion speaks WebSocket only");
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  httpServer.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    const extensionId = extensionIdFromOrigin(origin);
    // Finishing the handshake just to close it carries the reason back to the
    // extension; a pre-upgrade status code would be swallowed by the browser.
    // Nothing is ever read from these sockets: no "connection" event is
    // emitted, so no message handler is ever attached.
    const closeWith = (code: number, reason: string): void => {
      wss.handleUpgrade(req, socket, head, (ws) => ws.close(code, reason));
    };

    // Layer 1: a browser page always sends its own Origin, so anything that
    // is not the froede extension is rejected here. Non-browser clients can
    // omit or forge Origin, which is why the token layer exists below.
    const originTrusted =
      origin === undefined
        ? true
        : trustAnyExtension
          ? origin.startsWith("chrome-extension://")
          : extensionId !== null && approvedIds.has(extensionId);
    if (!originTrusted) {
      if (extensionId !== null) {
        // A real extension we don't trust yet: say so, and offer to pair.
        closeWith(CLOSE_EXTENSION_NOT_ALLOWED, `extension_not_allowed:${extensionId}`);
        void offerPairing(extensionId);
      } else {
        // A web page (or something posing as one) gets nothing back.
        log(`rejected connection: origin ${String(origin)}`);
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
      }
      return;
    }

    // Layer 2: shared token, constant-time comparison.
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const token = url.searchParams.get("token") ?? "";
    if (!tokensMatch(options.token, token)) {
      log("rejected connection: bad token");
      if (origin !== undefined) {
        // The extension is already trusted, so "your token is stale" is
        // actionable feedback, not a leak: a web page never reaches here.
        closeWith(CLOSE_BAD_TOKEN, "bad_token");
      } else {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
      }
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  // Serialize writes: one edit at a time, in arrival order.
  let queue: Promise<void> = Promise.resolve();

  wss.on("connection", (ws: WebSocket) => {
    log("extension connected");
    ws.on("message", (data) => {
      queue = queue.then(() => handleMessage(ws, String(data))).catch(() => {});
    });
    ws.on("close", () => log("extension disconnected"));
  });

  async function handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let requestId = "";
    try {
      const parsed = ClientMessage.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        send(ws, {
          type: "write-result",
          requestId: "",
          ok: false,
          error: "malformed message",
        });
        return;
      }
      const msg = parsed.data;
      requestId = msg.requestId;

      if (msg.type === "ping") {
        send(ws, {
          type: "pong",
          requestId,
          protocolVersion:
            msg.protocolVersion >= MIN_PROTOCOL_VERSION &&
            msg.protocolVersion < PROTOCOL_VERSION
              ? msg.protocolVersion
              : PROTOCOL_VERSION,
          companionVersion: COMPANION_VERSION,
          root: options.root,
        });
        return;
      }

      if (msg.type === "undo" || msg.type === "redo") {
        const done =
          msg.type === "undo" ? await history.undo() : await history.redo();
        const files = done.files.map(relativeToRoot).join(", ");
        log(`${msg.type}: ${done.label} (${files})`);
        const depth = history.depth();
        send(ws, {
          type: "write-result",
          requestId,
          ok: true,
          file: files,
          undoDepth: depth.undo,
          redoDepth: depth.redo,
        });
        return;
      }

      if (msg.type === "page-info") {
        const { absFile } = await locatePage(siteRoot, msg.urlPath);
        const html = await fs.readFile(absFile, "utf8");
        const generator = await findGenerator(options.root, absFile, html);
        const depth = history.depth();
        send(ws, {
          type: "page-info",
          requestId,
          ok: true,
          file: relativeToRoot(absFile),
          generatedBy: generator?.name,
          sourceReachable: generator ? generator.script !== null : undefined,
          startIn: generator?.startIn && path.basename(generator.startIn),
          site:
            generator?.startIn &&
            path.relative(generator.startIn, siteRoot).split(path.sep).join("/"),
          undoDepth: depth.undo,
          redoDepth: depth.redo,
        });
        return;
      }

      if (msg.type === "slide-op") {
        history.begin();
        await applySlideOp({
          root: siteRoot,
          urlPath: msg.urlPath,
          containerPath: msg.containerPath,
          slides: msg.slides,
          op: msg.op,
          index: msg.index,
          to: msg.to,
          activeClass: msg.activeClass,
          expect: msg.expect,
        });
        await finish(ws, requestId, `${msg.op} slide`, true);
        return;
      }

      // One user action = one history entry, even if it spans several files.
      history.begin();
      await applyEdit(msg);
      await finish(ws, requestId, EDIT_LABELS[msg.type] ?? msg.type, msg.target.kind === "static-html");
    } catch (err) {
      // A failed action must not leave a half-open entry in the history.
      history.abort();
      if (!(err instanceof Error) || err.name !== "FroedeError") {
        console.error(err);
      }
      send(ws, {
        type: "write-result",
        requestId,
        ok: false,
        error: publicErrorMessage(err),
      });
    }
  }

  /** Sends an edit on one element to the code that knows its kind of file. */
  async function applyEdit(msg: Extract<ClientMessage, { target: EditTarget }>): Promise<void> {
    const { target } = msg;
    if (target.kind === "react") {
      const at = { root: options.root, ...target };
      if (msg.type === "duplicate-element") {
        throw new FroedeError("duplicating is not available on React pages yet");
      }
      if (msg.type === "write-text") await applyReactTextEdit({ ...msg, ...at });
      else if (msg.type === "write-content") await applyReactContentEdit({ ...msg, ...at });
      else if (msg.type === "write-style") await applyReactStyleEdit({ ...msg, ...at });
      else if (msg.type === "write-attr") await applyReactAttrEdit({ ...msg, ...at });
      else await applyReactDelete({ ...msg, ...at });
      return;
    }
    const at = { root: siteRoot, ...target };
    if (msg.type === "duplicate-element") await applyStaticDuplicate({ ...msg, ...at });
    else if (msg.type === "write-text") await applyStaticTextEdit({ ...msg, ...at });
    else if (msg.type === "write-content") await applyStaticContentEdit({ ...msg, ...at });
    else if (msg.type === "write-style") await applyStaticStyleEdit({ ...msg, ...at });
    else if (msg.type === "write-attr") await applyStaticAttrEdit({ ...msg, ...at });
    else await applyStaticDelete({ ...msg, ...at });
  }

  /**
   * Closes one user action: saves it at the source too when the page is
   * generated, files everything under a single undo step and reports back.
   */
  async function finish(
    ws: WebSocket,
    requestId: string,
    label: string,
    isStatic: boolean,
  ): Promise<void> {
    const [change] = history.current();
    let alsoSaved: string[] = [];
    let overwrittenBy: string | undefined;
    if (change && isStatic) {
      const generator = await findGenerator(options.root, change.file, change.before);
      if (generator) {
        // The page itself is already written: failing to reach its source is
        // something to report, never a reason to lose that edit's undo step.
        const saved = await saveAtSource({
          root: options.root,
          absFile: change.file,
          before: change.before,
          after: change.after,
          generator,
          minContext: label.endsWith(" slide") ? 160 : undefined,
        }).catch(() => []);
        alsoSaved = saved.map(relativeToRoot);
        if (saved.length === 0) overwrittenBy = generator.name;
      }
    }
    const file = change ? relativeToRoot(change.file) : undefined;
    history.commit(label);
    log(`wrote ${[file, ...alsoSaved].join(", ")}`);
    const depth = history.depth();
    send(ws, {
      type: "write-result",
      requestId,
      ok: true,
      file,
      alsoSaved: alsoSaved.length > 0 ? alsoSaved : undefined,
      overwrittenBy,
      undoDepth: depth.undo,
      redoDepth: depth.redo,
    });
  }

  function send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    // Layer 3: loopback only, never reachable from the network.
    httpServer.listen(options.port, "127.0.0.1", resolve);
  });

  return {
    port: options.port,
    close: () =>
      new Promise((resolve) => {
        wss.close();
        httpServer.close(() => resolve());
      }),
  };
}
