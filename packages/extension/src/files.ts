/// <reference path="./types.d.ts" />
// The window where a loose HTML file is chosen once. Chrome only lets a page
// pick a file (and grant write access) in answer to a click, and the page that
// is being edited cannot be trusted with the handle, so this small page of the
// extension does it and keeps the handle where only the extension can read it.
(() => {
  const t = froedeI18n.t;
  const params = new URLSearchParams(location.search);
  const pageUrl = params.get("url") ?? "";
  const tabId = Number(params.get("tab"));
  const wanted = decodeURIComponent(pageUrl.split("?")[0]!.split("#")[0]!.split("/").pop() ?? "");
  const engine = froedeFileBackend.create(froedeFileBackend.idbStore());

  const $ = (id: string): HTMLElement => document.getElementById(id)!;
  const title = $("title");
  const text = $("text");
  const main = $("main") as HTMLButtonElement;
  const other = $("other") as HTMLButtonElement;
  const message = $("message");

  function say(words: string, kind: "ok" | "err" | ""): void {
    message.textContent = words;
    message.className = kind;
  }

  interface PickerWindow {
    showOpenFilePicker(options: object): Promise<
      Array<{
        name: string;
        requestPermission(o: { mode: "readwrite" }): Promise<string>;
      }>
    >;
  }

  function done(name: string): void {
    title.textContent = t("All set");
    text.innerHTML = "";
    text.append(t("froede saves into {name} by itself now. Go back to your page and edit.", { name }));
    main.hidden = true;
    other.hidden = true;
    say(t("You can close this window."), "ok");
    void chrome.runtime.sendMessage({ kind: "froede-file-chosen", tabId } satisfies FroedeRuntimeMessage);
    setTimeout(() => window.close(), 1400);
  }

  async function choose(): Promise<void> {
    try {
      const [handle] = await (window as unknown as PickerWindow).showOpenFilePicker({
        multiple: false,
        types: [{ description: "HTML", accept: { "text/html": [".html", ".htm"] } }],
      });
      if (!handle) return;
      // Asked in the same click: Chrome shows one question for both.
      const permission = await handle.requestPermission({ mode: "readwrite" });
      if (permission !== "granted") {
        say(t("Without permission to save, froede cannot write into the file. Try again and allow it."), "err");
        return;
      }
      await engine.adopt(pageUrl, handle as never);
      done(handle.name);
    } catch (err) {
      // Closing the picker is not a failure worth a red message.
      if (err instanceof DOMException && err.name === "AbortError") return;
      say(t("Chrome did not let froede open the file ({why})", { why: err instanceof Error ? err.message : String(err) }), "err");
    }
  }

  async function allowAgain(): Promise<void> {
    const handle = await engine.handle(pageUrl);
    if (!handle) return void (await choose());
    try {
      const permission = await handle.requestPermission?.({ mode: "readwrite" });
      if (permission !== "granted") {
        say(t("Without permission to save, froede cannot write into the file. Try again and allow it."), "err");
        return;
      }
      done(handle.name);
    } catch (err) {
      say(String(err instanceof Error ? err.message : err), "err");
    }
  }

  void (async () => {
    const status = await engine.status(pageUrl);
    if (status.chosen) {
      title.textContent = t("Allow froede to save again");
      text.textContent = t("Chrome asks again now and then. One click, and froede keeps saving into {name}.", { name: status.name ?? wanted });
      main.textContent = t("Allow saving into {name}", { name: status.name ?? wanted });
      main.onclick = () => void allowAgain();
      other.hidden = false;
      other.textContent = t("It is another file");
      other.onclick = () => void choose();
    } else {
      title.textContent = t("Choose the file you are editing");
      text.textContent = t("Pick {name} once. froede checks it is the page that is open and, from then on, every change is saved into it by itself. Nothing is installed and nothing is uploaded.", { name: wanted || "the .html file" });
      main.textContent = t("Choose {name}", { name: wanted || "the file" });
      main.onclick = () => void choose();
    }
  })();
})();
