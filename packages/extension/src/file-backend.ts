/// <reference path="./types.d.ts" />
// Saves edits straight into an HTML file the user picked, with no companion and
// nothing to start. It answers the same messages the companion does, so the
// rest of the extension does not care which one it is talking to.
//
// The file is reached through a File System Access handle the user gave us
// once (files.html asks for it). Chrome lets only a page with a user gesture
// pick it, so this code never opens a picker: it only uses the handle that
// was kept in IndexedDB.
//
// Safety, in the order it is checked on every write:
//   1. the handle must still be allowed to write;
//   2. the file on disk must be EXACTLY what froede last read or wrote, so
//      nothing done by hand or by another program is ever overwritten;
//   3. the page that is open must be the file that was chosen (fingerprint).

declare const froedeShared: typeof import("froede-html-edit") & {
  ClientMessage: typeof import("froede-protocol").ClientMessage;
};

const froedeFileBackend = (() => {
  interface Writable {
    write(data: string): Promise<void>;
    close(): Promise<void>;
  }
  /** The part of a FileSystemFileHandle used here (and what a test can fake). */
  interface Handle {
    name: string;
    getFile(): Promise<{ text(): Promise<string> }>;
    createWritable(): Promise<Writable>;
    queryPermission?(options: { mode: "readwrite" }): Promise<string>;
    requestPermission?(options: { mode: "readwrite" }): Promise<string>;
  }
  interface Entry {
    label: string;
    before: string;
    after: string;
  }
  interface FileRecord {
    handle: Handle | null;
    /** What the file held when froede last read or wrote it. */
    lastText: string | null;
    undo: Entry[];
    redo: Entry[];
  }
  interface Store {
    get(key: string): Promise<FileRecord | undefined>;
    set(key: string, value: FileRecord): Promise<void>;
  }
  type Answer = Record<string, unknown> & { ok: boolean };

  const MAX_ENTRIES = 50;
  /** Plenty for a session, and bounded so the history cannot fill the disk. */
  const MAX_CHARS = 8_000_000;

  const LABELS: { [type: string]: string } = {
    "write-text": "text edit",
    "write-content": "text edit",
    "write-style": "style change",
    "write-attr": "attribute change",
    "delete-element": "delete",
    "duplicate-element": "duplicate",
  };

  /** The address of a page without what does not change the file. */
  function keyOf(url: string): string {
    const u = new URL(url);
    u.hash = "";
    u.search = "";
    return u.href;
  }

  function idbStore(): Store {
    const open = (): Promise<IDBDatabase> =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("froede-files", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("records");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const run = async <T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
      const db = await open();
      try {
        return await new Promise<T>((resolve, reject) => {
          const tx = db.transaction("records", mode);
          const request = use(tx.objectStore("records"));
          // Done when the transaction is committed, not when the request ran:
          // a page closed in between would otherwise lose what it just kept.
          tx.oncomplete = () => resolve(request.result);
          tx.onerror = () => reject(tx.error ?? request.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    };
    return {
      get: (key) => run("readonly", (s) => s.get(key)) as Promise<FileRecord | undefined>,
      set: async (key, value) => void (await run("readwrite", (s) => s.put(value, key))),
    };
  }

  function create(store: Store) {
    const cache = new Map<string, FileRecord>();
    /** One thing at a time per file, in the order it was asked. */
    let queue: Promise<unknown> = Promise.resolve();
    const inQueue = <T>(job: () => Promise<T>): Promise<T> => {
      const run = queue.then(job, job);
      queue = run.catch(() => {});
      return run;
    };

    async function load(key: string): Promise<FileRecord> {
      let record = cache.get(key);
      if (!record) {
        record = (await store.get(key)) ?? { handle: null, lastText: null, undo: [], redo: [] };
        cache.set(key, record);
      }
      return record;
    }

    const persist = (key: string, record: FileRecord): void => {
      void store.set(key, record).catch(() => {});
    };

    const depth = (r: FileRecord): { undoDepth: number; redoDepth: number } => ({
      undoDepth: r.undo.length,
      redoDepth: r.redo.length,
    });

    const NEED_FILE =
      "choose the file this page comes from, once, and froede saves into it by itself from then on";
    const NEED_PERMISSION =
      "Chrome stopped allowing froede to save into that file (it forgets this now and then) - allow it again, it takes one click";

    /** Checks the handle can write; says what to ask the user when it cannot. */
    async function usable(record: FileRecord): Promise<Answer | null> {
      if (!record.handle) return { ok: false, needsFile: true, error: NEED_FILE };
      let permission = "granted";
      try {
        permission = (await record.handle.queryPermission?.({ mode: "readwrite" })) ?? "granted";
      } catch {
        permission = "denied";
      }
      if (permission !== "granted") return { ok: false, needsPermission: true, error: NEED_PERMISSION };
      return null;
    }

    async function readDisk(handle: Handle): Promise<string> {
      return (await handle.getFile()).text();
    }

    async function writeDisk(handle: Handle, text: string): Promise<void> {
      const out = await handle.createWritable();
      try {
        await out.write(text);
      } finally {
        await out.close();
      }
    }

    const CHANGED =
      "the file was changed outside froede since froede last read it, so nothing was written - the page reloads to start from what is on disk now";

    /**
     * The first message of every visit: finds out whether this page can be
     * saved, and takes the file as it is NOW as the starting point.
     */
    function info(url: string, fingerprint: string | undefined): Promise<Answer> {
      return inQueue(async () => {
        const key = keyOf(url);
        const record = await load(key);
        const blocked = await usable(record);
        if (blocked) return blocked;
        const handle = record.handle!;
        let text: string;
        try {
          text = await readDisk(handle);
        } catch {
          return { ok: false, needsFile: true, error: "froede cannot read that file any more - choose it again" };
        }
        if (fingerprint !== undefined && froedeShared.pageFingerprint(text) !== fingerprint) {
          record.lastText = null;
          return {
            ok: false,
            wrongFile: true,
            error: `${handle.name} is not what this page shows (the file changed since the page loaded, or it is another file) - choose the right file, or reload the page`,
          };
        }
        record.lastText = text;
        persist(key, record);
        return { ok: true, file: handle.name, mode: "file", ...depth(record) };
      });
    }

    function applyEdit(source: string, payload: { [k: string]: unknown }): string {
      const parsed = froedeShared.ClientMessage.safeParse({ requestId: "file", ...payload });
      if (!parsed.success) throw new froedeShared.FroedeError("malformed message");
      const msg = parsed.data;
      if (msg.type === "slide-op") {
        throw new froedeShared.FroedeError(
          "moving, copying or deleting whole slides of a loose file needs the companion for now (npx froede)",
        );
      }
      if (!("target" in msg)) throw new froedeShared.FroedeError("malformed message");
      if (msg.target.kind !== "static-html") {
        throw new froedeShared.FroedeError("a loose file can only be a plain HTML page");
      }
      const at = { domPath: msg.target.domPath };
      switch (msg.type) {
        case "write-text":
          return froedeShared.editText(source, { ...at, previousText: msg.previousText, newText: msg.newText });
        case "write-content":
          return froedeShared.editContent(source, {
            ...at,
            previousText: msg.previousText,
            nodeCount: msg.nodeCount,
            tokens: msg.tokens,
          });
        case "write-style":
          return froedeShared.editStyle(source, { ...at, previousStyle: msg.previousStyle, style: msg.style });
        case "write-attr":
          return froedeShared.editAttr(source, {
            ...at,
            name: msg.name,
            previousValue: msg.previousValue,
            newValue: msg.newValue,
          });
        case "delete-element":
          return froedeShared.deleteElement(source, { ...at, previousTag: msg.previousTag });
        case "duplicate-element":
          return froedeShared.duplicateElement(source, { ...at, previousTag: msg.previousTag });
        default:
          throw new froedeShared.FroedeError("malformed message");
      }
    }

    function fail(err: unknown): Answer {
      if (err instanceof Error && err.name === "FroedeError") return { ok: false, error: err.message };
      console.error(err);
      return { ok: false, error: "could not save into the file (see the extension's console)" };
    }

    /** Reads the file, checks nothing moved under us, and hands back its text. */
    async function current(record: FileRecord): Promise<{ text: string; fail?: undefined } | { fail: Answer }> {
      const blocked = await usable(record);
      if (blocked) return { fail: blocked };
      let text: string;
      try {
        text = await readDisk(record.handle!);
      } catch {
        return { fail: { ok: false, needsFile: true, error: "froede cannot read that file any more - choose it again" } };
      }
      if (record.lastText === null) {
        return { fail: { ok: false, changed: true, error: "froede has not checked this file against the page yet - the page reloads to do it" } };
      }
      if (text !== record.lastText) {
        record.lastText = null;
        return { fail: { ok: false, changed: true, error: CHANGED } };
      }
      return { text };
    }

    function write(url: string, payload: { [k: string]: unknown }): Promise<Answer> {
      return inQueue(async () => {
        const key = keyOf(url);
        const record = await load(key);
        try {
          const now = await current(record);
          if (now.fail) return now.fail;
          const after = applyEdit(now.text, payload);
          if (after === now.text) return { ok: true, file: record.handle!.name, ...depth(record) };
          await writeDisk(record.handle!, after);
          record.lastText = after;
          record.undo.push({ label: LABELS[String(payload.type)] ?? "edit", before: now.text, after });
          record.redo.length = 0;
          let size = record.undo.reduce((n, e) => n + e.before.length + e.after.length, 0);
          while (record.undo.length > MAX_ENTRIES || (size > MAX_CHARS && record.undo.length > 1)) {
            const gone = record.undo.shift()!;
            size -= gone.before.length + gone.after.length;
          }
          persist(key, record);
          return { ok: true, file: record.handle!.name, ...depth(record) };
        } catch (err) {
          return fail(err);
        }
      });
    }

    function step(url: string, direction: "undo" | "redo"): Promise<Answer> {
      return inQueue(async () => {
        const key = keyOf(url);
        const record = await load(key);
        try {
          const from = direction === "undo" ? record.undo : record.redo;
          const to = direction === "undo" ? record.redo : record.undo;
          const entry = from[from.length - 1];
          if (!entry) return { ok: false, error: `nothing to ${direction}` };
          const now = await current(record);
          if (now.fail) return now.fail;
          const expected = direction === "undo" ? entry.after : entry.before;
          if (now.text !== expected) {
            record.lastText = null;
            return { ok: false, changed: true, error: `cannot ${direction}: the file changed outside froede since the edit - your own changes would be lost` };
          }
          const wanted = direction === "undo" ? entry.before : entry.after;
          await writeDisk(record.handle!, wanted);
          record.lastText = wanted;
          from.pop();
          to.push(entry);
          persist(key, record);
          return { ok: true, file: record.handle!.name, ...depth(record) };
        } catch (err) {
          return fail(err);
        }
      });
    }

    /** What the popup and the page need to know without touching the file. */
    async function status(url: string): Promise<{ chosen: boolean; name?: string; permission: string }> {
      const record = await load(keyOf(url));
      if (!record.handle) return { chosen: false, permission: "none" };
      let permission = "granted";
      try {
        permission = (await record.handle.queryPermission?.({ mode: "readwrite" })) ?? "granted";
      } catch {
        permission = "denied";
      }
      return { chosen: true, name: record.handle.name, permission };
    }

    /** Keeps a freshly chosen handle, forgetting what belonged to the old one. */
    async function adopt(url: string, handle: Handle): Promise<void> {
      const key = keyOf(url);
      const record: FileRecord = { handle, lastText: null, undo: [], redo: [] };
      cache.set(key, record);
      await store.set(key, record);
    }

    /** The handle kept for a page, for the window that asks to allow it again. */
    async function handleOf(url: string): Promise<Handle | null> {
      return (await load(keyOf(url))).handle;
    }

    /** Reloads the stored record, for a page that may have changed it (files.html). */
    function forget(): void {
      cache.clear();
    }

    return { info, write, undo: (url: string) => step(url, "undo"), redo: (url: string) => step(url, "redo"), status, adopt, forget, handle: handleOf };
  }

  return { create, idbStore, keyOf, LABELS };
})();
