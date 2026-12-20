/// <reference path="./types.d.ts" />
// The window that opens from the toolbar button. It says in one sentence what
// to do next, which depends on where you are: a file on your disk, a localhost
// page the companion is not connected to yet, or one it is.
(() => {
  const t = froedeI18n.t;
  const DEFAULT_PORT = 4519;
  const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

  const say = $("say");
  const toggleBtn = $<HTMLButtonElement>("toggle");
  const accessBtn = $<HTMLButtonElement>("access");
  const details = $<HTMLDetailsElement>("connection");
  const portInput = $<HTMLInputElement>("port");
  const tokenInput = $<HTMLInputElement>("token");
  const statusEl = $("status");
  const testBtn = $<HTMLButtonElement>("test");
  const fixEl = $("fix");
  const fixCmdEl = $("fix-cmd");
  const copyBtn = $<HTMLButtonElement>("copy");

  $("version").textContent = `v${chrome.runtime.getManifest().version}`;
  $("connection-title").textContent = t("Connection to your project");
  $("port-label").textContent = t("Companion port");
  $("token-label").textContent = t("Pairing token");
  tokenInput.placeholder = t("paste the token printed by npx froede");
  testBtn.textContent = t("Save and test");
  $("fix-title").textContent = t("Run this in your project");
  copyBtn.textContent = t("Copy command");

  /**
   * `?url=` and `?tab=` let a test or a screenshot show the window for another
   * page than the one in front; the button itself never passes them.
   */
  const params = new URLSearchParams(location.search);

  function sentence(text: string, kind: "" | "ok" | "warn" = ""): void {
    say.textContent = text;
    say.className = kind;
  }

  function setStatus(text: string, kind: "ok" | "err" | ""): void {
    statusEl.textContent = text;
    statusEl.className = kind;
  }

  function setFix(command: string | undefined): void {
    fixEl.hidden = !command;
    fixCmdEl.textContent = command ?? "";
  }

  function setEditing(enabled: boolean): void {
    toggleBtn.textContent = enabled ? t("Editing: press to stop") : t("Edit this page");
    toggleBtn.classList.toggle("on", enabled);
  }

  copyBtn.addEventListener("click", () => {
    void navigator.clipboard.writeText(fixCmdEl.textContent ?? "").then(() => {
      copyBtn.textContent = t("Copied");
      setTimeout(() => (copyBtn.textContent = t("Copy command")), 1200);
    });
  });

  async function activeTab(): Promise<{ id?: number; url: string }> {
    const forced = params.get("url");
    const id = params.get("tab");
    if (forced) return { id: id ? Number(id) : undefined, url: forced };
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return { id: tab?.id, url: tab?.url ?? "" };
  }

  /** Whether edit mode is on in that tab; null when froede is not running there. */
  function tabState(tabId: number | undefined): Promise<boolean | null> {
    return new Promise((resolve) => {
      if (tabId === undefined) return resolve(null);
      chrome.tabs.sendMessage(tabId, { kind: "froede-state" } satisfies FroedeContentMessage, (response) => {
        void chrome.runtime.lastError;
        resolve(response ? response.enabled === true : null);
      });
    });
  }

  function toggle(tabId: number | undefined): void {
    toggleBtn.onclick = () => {
      if (tabId === undefined) return;
      chrome.tabs.sendMessage(tabId, { kind: "froede-toggle" } satisfies FroedeContentMessage, (response) => {
        void chrome.runtime.lastError;
        if (!response) {
          sentence(t("froede is not running on this page yet. Reload the page and press Edit again."), "warn");
          return;
        }
        setEditing(response.enabled === true);
        // Out of the way, so the page can be clicked straight away.
        if (response.enabled && !params.has("url")) window.close();
      });
    };
  }

  // ---- a file on the disk ---------------------------------------------------------------
  async function showFile(tab: { id?: number; url: string }): Promise<void> {
    const allowed = await chrome.extension.isAllowedFileSchemeAccess();
    if (!allowed) {
      sentence(t("To edit files on your computer, turn on “Allow access to file URLs” for froede. You only do it once."), "warn");
      accessBtn.hidden = false;
      accessBtn.textContent = t("Open the setting");
      accessBtn.onclick = () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
      return;
    }
    const running = await tabState(tab.id);
    if (running === null) {
      sentence(t("froede is not running on this page yet. Reload the page, then open this window again."), "warn");
      return;
    }
    const file = await froedeFileBackend.create(froedeFileBackend.idbStore()).status(tab.url);
    const ready = file.chosen && file.permission === "granted";
    toggleBtn.hidden = false;
    setEditing(running);
    if (ready) sentence(t("Ready: every change is saved into {name} by itself. Press Edit and click what you want to change.", { name: file.name ?? "" }), "ok");
    else if (file.chosen) sentence(t("Chrome asks again, now and then, for permission to save into {name}. Press Edit and allow it.", { name: file.name ?? "" }));
    else sentence(t("This page is a file on your computer. Press Edit and tell froede which one it is, only the first time. After that, everything saves itself."));
    toggle(tab.id);
  }

  // ---- a localhost page ------------------------------------------------------------------
  function test(tab: { id?: number }, auto: boolean): void {
    setStatus(t("connecting..."), "");
    const port = Number(portInput.value) || DEFAULT_PORT;
    void chrome.storage.local.set({ port, token: tokenInput.value.trim() }).then(() => {
      chrome.runtime.sendMessage(
        { kind: "froede-test" } satisfies FroedeRuntimeMessage,
        async (response: FroedeTestResponse | undefined) => {
          const running = await tabState(tab.id);
          if (response?.ok) {
            setStatus(t("connected to {root}", { root: response.root ?? "?" }), "ok");
            setFix(undefined);
            sentence(t("Connected to your project. Press Edit and click what you want to change."), "ok");
            toggleBtn.hidden = false;
            setEditing(running === true);
            details.open = false;
          } else {
            setStatus(response?.error ?? t("no response"), auto ? "" : "err");
            setFix(response?.fix);
            sentence(
              t("Not connected to your project yet. In its folder, run  npx froede  and paste the token below."),
              "warn",
            );
            toggleBtn.hidden = true;
            details.open = true;
          }
        },
      );
    });
  }

  async function showLocal(tab: { id?: number; url: string }): Promise<void> {
    details.hidden = false;
    toggle(tab.id);
    testBtn.onclick = () => test(tab, false);
    const stored = await chrome.storage.local.get({ port: DEFAULT_PORT, token: "" });
    portInput.value = String(stored.port ?? DEFAULT_PORT);
    tokenInput.value = String(stored.token ?? "");
    if (tokenInput.value) test(tab, true);
    else {
      sentence(t("Not connected to your project yet. In its folder, run  npx froede  and paste the token below."), "warn");
      details.open = true;
    }
  }

  void (async () => {
    const tab = await activeTab();
    if (tab.url.startsWith("file:")) await showFile(tab);
    else if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(tab.url)) await showLocal(tab);
    else sentence(t("froede edits HTML files on your computer and pages on localhost. Open one of them and press the froede button again."));
  })();
})();
