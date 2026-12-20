/// <reference path="./types.d.ts" />
// Content script: picks elements, moves and resizes them, edits text in place
// and, on a deck, adds the strip of slides. Talks ONLY to the background
// worker (never to the companion directly - see background.ts).
//
// It is injected before any script of the page so that its event guard is the
// first listener on `window`: while edit mode is on, what the user presses is
// meant for froede, and a deck must not also take it as "next slide".
(() => {
  const t = froedeI18n.t;
  const STYLE_ID = "froede-style";
  const RESUME_KEY = "froede-resume";
  /**
   * How far the pointer must travel before a press counts as a drag. A plain
   * click carries a pixel or two of hand tremor, and writing that to disk
   * produced real diffs like `transform: translate(2px, 0px)` from a click
   * that never meant to move anything.
   */
  const DRAG_DEAD_ZONE = 5;
  const SNAP = 7;
  const PANEL_WIDTH = 264;
  const FRAME_MARGIN = 24;

  type Corner = "nw" | "ne" | "sw" | "se";
  interface Drag {
    move(event: MouseEvent): void;
    up(event: MouseEvent): void;
  }
  interface TextEdit {
    el: HTMLElement;
    commit(): void;
    cancel(): void;
  }
  /** What survives a reload of the page while edit mode is on. */
  interface Resume {
    slide?: number;
    stripHidden?: boolean;
    focusList?: boolean;
    message?: string;
    warn?: boolean;
  }

  let picking = false;
  let drag: Drag | null = null;
  let textEdit: TextEdit | null = null;
  let hoverEl: Element | null = null;
  let selectedEl: HTMLElement | null = null;
  // Set right after a drag so the click that follows the mouseup doesn't
  // re-select or deselect the element we just moved.
  let suppressClick = false;
  /** True while froede itself presses a key on the page (see goToSlide). */
  let pressing = false;
  let undoDepth = 0;
  let redoDepth = 0;

  let deck: FroedeDeck | null = null;
  let strip: FroedeSlidesPanel | null = null;
  let stripHidden = false;
  let activeSlide = -1;
  let frame = { x: 0, y: 0, scale: 1 };
  let slideWatcher: MutationObserver | null = null;

  chrome.runtime.onMessage.addListener(
    (message: FroedeContentMessage, _sender, sendResponse) => {
      if (message.kind === "froede-toggle") {
        if (picking) disable();
        else enable();
        sendResponse({ enabled: picking });
      }
      if (message.kind === "froede-state") sendResponse({ enabled: picking });
      if (message.kind === "froede-resync" && picking) void connect();
    },
  );

  // ---- on / off ------------------------------------------------------------

  function enable(resumed?: Resume): void {
    if (picking) return;
    picking = true;
    injectStyle();
    window.addEventListener("scroll", onViewChange, true);
    window.addEventListener("resize", onResize);
    stripHidden = resumed?.stripHidden ?? innerWidth < 900;
    openDeck(resumed);
    remember();
    void connect();
    if (resumed) {
      if (resumed.message) froedeUi.toast(resumed.message, resumed.warn ? "warn" : "info", 4200);
      return;
    }
    froedeUi.toast(
      deck
        ? t("{n} slides. Click and type. Drag to move. Esc to finish.", {
            n: deck.slides.length,
          })
        : t("Click and type. Drag to move. Esc to finish."),
      "info",
      4600,
    );
  }

  function disable(): void {
    textEdit?.commit();
    flushNudge();
    deselect();
    clearHover();
    hideGuides();
    closeDeck();
    historyBadge?.remove();
    historyBadge = null;
    picking = false;
    sessionStorage.removeItem(RESUME_KEY);
    window.removeEventListener("scroll", onViewChange, true);
    window.removeEventListener("resize", onResize);
    froedeToolbar.forget();
    froedeUi.toast(t("froede: edit mode off"));
  }

  /**
   * Edit mode belongs to the tab, not to one load of the page: a dev server
   * that reloads on every save would otherwise end it after each edit.
   */
  function remember(extra: Partial<Resume> = {}): void {
    const state: Resume = { stripHidden, ...extra };
    if (deck && state.slide === undefined && activeSlide >= 0) state.slide = activeSlide;
    try {
      sessionStorage.setItem(RESUME_KEY, JSON.stringify(state));
    } catch {
      // storage is blocked on this page: edit mode just won't outlive a reload
    }
  }

  function resume(): void {
    let saved: Resume;
    try {
      const raw = sessionStorage.getItem(RESUME_KEY);
      if (!raw) return;
      saved = JSON.parse(raw) as Resume;
    } catch {
      return;
    }
    enable(saved);
    // A deck rendered by a framework may not be there yet.
    if (saved.slide !== undefined && !deck) {
      for (const delay of [150, 600, 1500]) {
        setTimeout(() => {
          if (picking && !deck) openDeck(saved);
        }, delay);
      }
    }
  }

  function reloadKeeping(extra: Partial<Resume>): void {
    remember(extra);
    if (deck && extra.slide !== undefined) {
      // Comes back on the right slide straight away if the deck reads its address.
      const hash = froedeDeck.hashFor(deck, activeSlide, extra.slide);
      if (hash) history.replaceState(history.state, "", hash);
    }
    location.reload();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(resume, 0), { once: true });
  } else resume();

  function isReactPage(): boolean {
    return document.querySelector("[data-froede-loc]") !== null;
  }

  /** Says right away if edits cannot be saved, instead of after the first one. */
  async function connect(): Promise<void> {
    if (isReactPage()) {
      const test = await send<FroedeTestResponse>({ kind: "froede-test" });
      if (!test.ok && picking) froedeUi.toast(`froede: ${test.error}`, "bad", 9000);
      return;
    }
    const info = await send<FroedePageInfo>({
      kind: "froede-page-info",
      urlPath: location.pathname,
      fingerprint: isLooseFile() ? fingerprint() : undefined,
    });
    if (!picking) return;
    if (!info.ok && askForFile(info)) return;
    if (!info.ok) {
      froedeUi.toast(`froede: ${t("edits to this page cannot be saved yet.")} ${t(info.error ?? "")}`, "bad", 9000);
      return;
    }
    showDepth(info.undoDepth, info.redoDepth);
    if (info.mode === "file") froedeUi.pill(t("Ready: saving into {name}", { name: info.file ?? "the file" }));
    if (!info.generatedBy) return;
    const note = {
      generatedBy: info.generatedBy,
      sourceReachable: info.sourceReachable === true,
      startIn: info.startIn,
      site: info.site,
    };
    if (strip) strip.setNote(note);
    else if (!note.sourceReachable) {
      froedeUi.toast(
        `froede: ${note.generatedBy} makes this page, and running it again erases edits made here`,
        "warn",
        8000,
      );
    }
  }

  /** A page opened straight from the disk, not served by anything. */
  function isLooseFile(): boolean {
    return location.protocol === "file:";
  }

  /**
   * What the page is made of, in the same terms froede-html-edit uses on the
   * file (see fingerprint.ts there): its elements in order and its text. If
   * both agree, the file the user chose is the page that is open.
   */
  function fingerprint(): string {
    const tags: string[] = [];
    let text = "";
    const skip = (el: Element): boolean => el.id === "froede-ui" || el.id === STYLE_ID;
    const visit = (parent: Element): void => {
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (!/^(script|style|template)$/i.test(parent.localName)) text += child.nodeValue ?? "";
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const el = child as Element;
          if (skip(el)) continue;
          tags.push(el.localName);
          visit(el);
        }
      }
    };
    tags.push(document.documentElement.localName);
    visit(document.documentElement);
    return froedeFingerprint.summarize(tags, text);
  }

  let asking = 0;

  /**
   * A loose file needs the user's one click before anything can be saved. Says
   * so plainly and opens the small window where that click goes. Returns
   * whether the answer was one of those.
   */
  function askForFile(answer: { needsFile?: boolean; needsPermission?: boolean; wrongFile?: boolean; error?: string }): boolean {
    if (!answer.needsFile && !answer.needsPermission && !answer.wrongFile) return false;
    // A newer answer replaces the question still on screen.
    froedeUi.closeDialog();
    const mine = ++asking;
    const question = answer.needsFile
      ? t("To save your changes, choose this file once. After that every change saves by itself.")
      : answer.needsPermission
        ? t("Chrome asks again, now and then, for permission to save into the file. One click.")
        : `${answer.error ?? ""}`;
    const label = answer.needsPermission ? t("Allow saving") : t("Choose the file");
    void froedeUi.ask<"pick">(question, [{ value: "pick", label, main: true }]).then((choice) => {
      if (choice === "pick" && mine === asking) void send({ kind: "froede-open-picker" });
    });
    return true;
  }

  function injectStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .froede-hover { outline: 1px solid rgba(91, 75, 255, .55) !important; outline-offset: 1px; cursor: pointer; }
      .froede-selected, .froede-editing { outline: 1.5px solid #5b4bff !important; outline-offset: 1px; }
      .froede-editing { cursor: text; }
      .froede-ok { outline: 1.5px solid #22a06b !important; outline-offset: 1px; }
      .froede-err { outline: 1.5px solid #d93a55 !important; outline-offset: 1px; }
      ${froedeDeck.stillRule("html.froede-deck body")}
      html.froede-framed { overflow: hidden !important; }
      html.froede-framed body {
        position: relative !important; width: 100vw !important; height: 100vh !important;
        margin: 0 !important; transition: none !important; transform-origin: 0 0 !important;
        transform: translate(var(--froede-x), var(--froede-y)) scale(var(--froede-scale)) !important;
      }
      html.froede-scrolling { padding-left: 232px !important; box-sizing: border-box !important; }
    `;
    document.documentElement.appendChild(style);
  }

  // ---- talking to the companion ----------------------------------------------

  async function send<T extends { ok: boolean; error?: string }>(
    message: FroedeRuntimeMessage,
  ): Promise<T> {
    const failed = (error: string): T => ({ ok: false, error }) as T;
    try {
      const response = (await chrome.runtime.sendMessage(message)) as T | undefined;
      return response ?? failed("no response from the extension background");
    } catch {
      // Chrome cuts the tab off when the extension itself is updated.
      return failed("froede was updated - reload this page to keep editing");
    }
  }

  /** Enough of a path to know the file by, without filling the screen. */
  function shortPath(file: string): string {
    return file.split("/").slice(-2).join("/");
  }

  function savedWhere(response: FroedeWriteResponse): { text: string; warn: boolean } {
    const file = shortPath(response.file ?? "source");
    if (response.overwrittenBy) {
      return {
        text: `saved to ${file} only. ${response.overwrittenBy} makes this page and will overwrite it next time it runs`,
        warn: true,
      };
    }
    const all = [file, ...(response.alsoSaved ?? []).map(shortPath)];
    return { text: `saved to ${all.join(" and ")}`, warn: false };
  }

  function flash(el: Element, name: "froede-ok" | "froede-err"): void {
    el.classList.add(name);
    setTimeout(() => el.classList.remove(name), 900);
  }

  /** Sends an edit that is already on screen, and takes it back if it fails. */
  async function save(
    el: HTMLElement,
    message: FroedeRuntimeMessage,
    revert: () => void,
  ): Promise<boolean> {
    const response = await send<FroedeWriteResponse>(message);
    showDepth(response.undoDepth, response.redoDepth);
    if (response.ok) {
      flash(el, "froede-ok");
      const { text, warn } = savedWhere(response);
      // Saving is the normal case, so it only gets a small "Saved" in the bar.
      // The big message is for what has to be read.
      if (warn || response.alsoSaved?.length) froedeUi.toast(`froede: ${text}`, warn ? "warn" : "info");
      else if (!froedeToolbar.saved()) froedeUi.pill(t("Saved"));
    } else {
      revert();
      flash(el, "froede-err");
      if (!askForFile(response)) froedeUi.toast(`froede: ${t(response.error ?? "")}`, "bad");
      // Written by hand elsewhere since froede read it: reading it again is the
      // only safe way on, and the page has to show what is on disk anyway.
      if (response.changed) setTimeout(() => reloadKeeping({ message: t("froede: the file changed outside froede, so the page was reloaded from it"), warn: true }), 1800);
    }
    strip?.redraw(activeSlide);
    redrawWhenSettled();
    return response.ok;
  }

  // ---- event guard -----------------------------------------------------------

  const MOUSE = new Set([
    "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick",
    "touchstart", "touchend",
  ]);
  const GUARDED = [
    ...MOUSE, "mousemove", "mouseover", "mouseout", "wheel", "keydown", "keyup", "keypress",
  ];

  function guard(event: Event): void {
    if (!picking || pressing) return;
    const type = event.type;

    if (drag && (type === "mousemove" || type === "mouseup")) {
      event.stopImmediatePropagation();
      if (type === "mousemove") drag.move(event as MouseEvent);
      else {
        const finished = drag;
        drag = null;
        finished.up(event as MouseEvent);
        reposition?.();
      }
      return;
    }

    if (froedeUi.owns(event)) {
      if (type === "mousemove" || type === "mouseover" || type === "mouseout") {
        clearHover();
        return;
      }
      event.stopImmediatePropagation();
      if (type === "mousedown" || type === "click") {
        // The click that ends a drag which began on the page is not a press.
        if (type === "click" && suppressClick) suppressClick = false;
        else froedeUi.dispatch(event as MouseEvent, type);
      } else if (type === "keydown") onKeyDown(event as KeyboardEvent);
      return;
    }

    if (type === "mouseover") onMouseOver(event);
    else if (type === "mouseout") clearHover();
    else if (type === "keydown") {
      if (textEdit) onEditKey(event as KeyboardEvent);
      else onKeyDown(event as KeyboardEvent);
    } else if (type === "mousedown") onMouseDown(event as MouseEvent);
    else if (type === "click") onClick(event as MouseEvent);
    else if (type === "dblclick") {
      event.stopImmediatePropagation();
      if (textEdit) trimWordSelection();
    }

    const presses = MOUSE.has(type) || type === "keyup" || type === "keypress" || type === "wheel";
    if (presses && (textEdit || deck?.kind === "single" || drag)) event.stopImmediatePropagation();
  }

  for (const type of GUARDED) {
    window.addEventListener(type, guard, {
      capture: true,
      passive: type === "wheel" || type.startsWith("touch"),
    });
  }

  // ---- what can be picked ----------------------------------------------------

  /**
   * What a press on `raw` refers to. The inside of a drawing is not something
   * the file lets you move piece by piece here, so it stands for the drawing.
   */
  function selectableEl(raw: EventTarget | null): HTMLElement | null {
    if (!(raw instanceof Element)) return null;
    let el: Element = raw;
    if (el instanceof SVGElement) {
      while (el instanceof SVGElement && el.ownerSVGElement) el = el.ownerSVGElement;
    } else if (!(el instanceof HTMLElement)) return null;
    if (/^(HTML|BODY|HEAD|SCRIPT|STYLE|IFRAME)$/.test(el.tagName)) return null;
    if (deck?.kind === "single") {
      const slide = deck.slides[activeSlide];
      // The slide and what holds it are the canvas, not a piece on it.
      if (!slide || el === slide || !slide.contains(el)) return null;
    }
    return el as HTMLElement;
  }

  /**
   * Text blocks size themselves to their content. Pinning their height only
   * clips or stretches them, and it is never what "make this a bit wider"
   * meant, so froede leaves height alone for them.
   */
  function isTextBlock(el: HTMLElement): boolean {
    if (/^(P|H1|H2|H3|H4|H5|H6|SPAN|A|LI|BLOCKQUOTE|LABEL|FIGCAPTION|STRONG|EM)$/.test(el.tagName)) {
      return true;
    }
    return el.children.length === 0 && (el.textContent ?? "").trim() !== "";
  }

  function hasOwnText(el: Element): boolean {
    return [...el.childNodes].some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
    );
  }

  const NOT_TYPED = "input, textarea, select, button, iframe, video, audio, canvas, table, script, style";

  /**
   * The element whose text a double click edits. A highlighted word or a link
   * is part of its sentence, so the whole sentence opens; in React, where an
   * inner tag often wraps an {expression}, plain text keeps opening by itself.
   */
  function textOwner(raw: HTMLElement): HTMLElement | null {
    let el: HTMLElement = raw;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el instanceof SVGElement) return null;
    const alone = el.children.length === 0;
    if (!(alone && isReactPage())) {
      while (
        el.parentElement &&
        getComputedStyle(el).display.startsWith("inline") &&
        hasOwnText(el.parentElement)
      ) {
        el = el.parentElement;
      }
    }
    if (!hasOwnText(el)) return null;
    if (el.querySelector(NOT_TYPED) || el.querySelectorAll("*").length > 200) return null;
    return el;
  }

  function domPath(el: Element): number[] | null {
    const path: number[] = [];
    let node: Element = el;
    while (node !== document.documentElement) {
      const parent = node.parentElement;
      if (!parent) return null;
      path.unshift(Array.prototype.indexOf.call(parent.children, node));
      node = parent;
    }
    return path;
  }

  function resolveTarget(el: HTMLElement): FroedeEditTarget | null {
    const loc = el.getAttribute("data-froede-loc");
    if (loc) {
      // "src/App.tsx:12:4" - path is forward-slash relative, so the last
      // two colon-separated fields are always line and column.
      const parts = loc.split(":");
      if (parts.length < 3) return null;
      const column = Number(parts.pop());
      const line = Number(parts.pop());
      const file = parts.join(":");
      if (!file || !Number.isInteger(line) || !Number.isInteger(column)) return null;
      return { kind: "react", file, line, column };
    }
    // A page annotated by the vite plugin is a React page; an element there
    // without the attribute is not mapped to source (component internals,
    // portals, etc.) and cannot be edited safely.
    if (isReactPage()) return null;
    const path = domPath(el);
    return path && { kind: "static-html", urlPath: location.pathname, domPath: path };
  }

  function targetOrExplain(el: HTMLElement): FroedeEditTarget | null {
    const target = resolveTarget(el);
    if (!target) {
      froedeUi.toast(
        t("froede: this element is not mapped to source (no data-froede-loc - is vite-plugin-froede installed?)"),
        "bad",
      );
    }
    return target;
  }

  // ---- loop instances ------------------------------------------------------

  /**
   * How many live DOM nodes come from the same source location. The vite
   * plugin stamps the JSX TEMPLATE, so every element rendered by a `.map()`
   * shares one data-froede-loc: on screen they look independent, but in the
   * file they are a single line. Editing "one" of them rewrites that line and
   * changes all of them, which is never what the click meant.
   */
  function sharedNodes(el: HTMLElement): Element[] {
    const loc = el.getAttribute("data-froede-loc");
    if (!loc) return [el];
    const escaped = loc.replace(/["\\]/g, "\\$&");
    return [...document.querySelectorAll(`[data-froede-loc="${escaped}"]`)];
  }

  /**
   * Runs `proceed`, unless this element is one of N loop instances and the
   * user backs out - then `onCancel` undoes whatever was applied
   * optimistically. When the user picks "only this one", `proceed` receives
   * this occurrence's index so the companion can isolate the edit to it;
   * `allowIsolate=false` (used for delete) drops that third choice entirely,
   * since isolating a delete would mean hiding one iteration rather than
   * actually removing anything, a different and more confusing guarantee.
   */
  async function guardShared(
    el: HTMLElement,
    what: string,
    proceed: (onlyInstance?: number) => void,
    onCancel: () => void,
    allowIsolate = true,
  ): Promise<void> {
    const nodes = sharedNodes(el);
    if (nodes.length <= 1) {
      proceed(undefined);
      return;
    }
    const n = nodes.length;
    const same = `This element is rendered ${n} times from the same line of source (a loop)`;
    const choice = await froedeUi.ask<"all" | "only">(
      allowIsolate
        ? `${same}. Change just this one, or all ${n}?`
        : `${same}, so ${what} will affect all ${n}.`,
      [
        ...(allowIsolate
          ? [{ value: "only" as const, label: "Change only this one", main: true }]
          : []),
        { value: "all" as const, label: `Change all ${n}`, main: !allowIsolate },
      ],
    );
    if (choice === null) onCancel();
    // DOM order matches the array's iteration order for a plain .map(), so
    // the position doubles as the loop index.
    else proceed(choice === "only" ? nodes.indexOf(el) : undefined);
  }

  // ---- hover -------------------------------------------------------------

  function onMouseOver(event: Event): void {
    if (textEdit || drag) return;
    const el = selectableEl(event.target);
    clearHover();
    if (el && el !== selectedEl) {
      hoverEl = el;
      el.classList.add("froede-hover");
    }
  }

  function clearHover(): void {
    hoverEl?.classList.remove("froede-hover");
    hoverEl = null;
  }

  // ---- history (undo / redo) -----------------------------------------------

  let historyBadge: HTMLElement | null = null;
  let badgeButtons: [HTMLButtonElement, HTMLButtonElement] | null = null;

  /** Shows whether there is something to undo, so it is not a leap of faith. */
  function showDepth(undo?: number, redo?: number): void {
    if (undo === undefined && redo === undefined) return;
    undoDepth = undo ?? 0;
    redoDepth = redo ?? 0;
    if (!picking) return;
    strip?.setHistory(undoDepth, redoDepth);
    if (strip && !stripHidden) {
      historyBadge?.remove();
      historyBadge = null;
      return;
    }
    if (!historyBadge) {
      if (undoDepth === 0 && redoDepth === 0) return;
      historyBadge = document.createElement("div");
      historyBadge.className = "badge";
      badgeButtons = [
        froedeUi.button(t("Undo (Ctrl+Z)"), "undo", () => void stepHistory("froede-undo")),
        froedeUi.button(t("Redo (Ctrl+Shift+Z)"), "redo", () => void stepHistory("froede-redo")),
      ];
      historyBadge.append(...badgeButtons);
      froedeUi.add(historyBadge);
    }
    badgeButtons![0].disabled = undoDepth === 0;
    badgeButtons![1].disabled = redoDepth === 0;
  }

  async function stepHistory(kind: "froede-undo" | "froede-redo"): Promise<void> {
    await flushNudge();
    const response = await send<FroedeWriteResponse>({ kind });
    showDepth(response.undoDepth, response.redoDepth);
    if (!response.ok) {
      froedeUi.toast(`froede: ${t(response.error ?? "")}`, "bad", 4200);
      return;
    }
    const message = `froede: ${kind === "froede-undo" ? "undid" : "redid"} an edit in ${(response.file ?? "source").split(", ").map(shortPath).join(" and ")}`;
    // The file just changed on disk, so any selection we still hold may point
    // at a node about to be replaced.
    deselect();
    clearHover();
    if (isReactPage()) froedeUi.toast(message); // HMR brings the page up to date
    else reloadKeeping({ message });
  }

  // ---- keyboard ------------------------------------------------------------

  function isTyping(event: Event): boolean {
    const el = froedeUi.owns(event) ? froedeUi.innerTarget(event) : event.target;
    if (!(el instanceof HTMLElement)) return false;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
  }

  const ARROWS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  function onKeyDown(event: KeyboardEvent): void {
    const handled = handleKey(event);
    if (handled) event.preventDefault();
    // On a deck every key is a command of the page: none of them may reach it.
    if (handled || deck?.kind === "single") event.stopImmediatePropagation();
  }

  function handleKey(event: KeyboardEvent): boolean {
    const { key } = event;
    if (isTyping(event)) {
      if (!froedeUi.owns(event) || (key !== "Enter" && key !== "Escape")) return false;
      (froedeUi.innerTarget(event) as HTMLElement).blur();
      return true;
    }
    if (froedeUi.dialogOpen()) {
      if (key !== "Escape") return false;
      froedeUi.closeDialog();
      return true;
    }
    const command = event.ctrlKey || event.metaKey;
    const inList = strip?.holdsFocus(event) === true;

    if (command) {
      const letter = key.toLowerCase();
      if (letter === "z" || letter === "y") {
        void stepHistory(letter === "y" || event.shiftKey ? "froede-redo" : "froede-undo");
        return true;
      }
      if (letter === "d" && selectedEl && !isReactPage()) {
        duplicateSelected(selectedEl);
        return true;
      }
      if (letter === "d" && canReorder() && !selectedEl) {
        void slideOp("duplicate", activeSlide);
        return true;
      }
      return false;
    }

    if (key === "Escape") {
      if (selectedEl) deselect();
      else disable();
      return true;
    }
    if (key === "Backspace" || key === "Delete") {
      if (inList && canReorder()) void slideOp("delete", activeSlide);
      else if (selectedEl) deleteSelected(selectedEl);
      else return false;
      return true;
    }
    if (selectedEl && key === "Enter" && event.shiftKey) {
      selectParent();
      return true;
    }

    const arrow = ARROWS[key];
    if (arrow && selectedEl && !inList) {
      const step = event.shiftKey ? 10 : 1;
      nudge(arrow[0] * step, arrow[1] * step);
      return true;
    }
    if (!deck) return false;
    if (arrow && event.altKey && canReorder()) {
      const to = activeSlide + arrow[0] + arrow[1];
      if (to >= 0 && to < deck.slides.length) void slideOp("move", activeSlide, to);
      return true;
    }
    if (deck.kind === "scroll" && !inList) return false; // the page scrolls itself
    const last = deck.slides.length - 1;
    const from = wantedSlide ?? activeSlide;
    if (arrow) return goToSlide(from + arrow[0] + arrow[1]);
    if (key === "PageDown") return goToSlide(from + 1);
    if (key === "PageUp") return goToSlide(from - 1);
    if (key === "Home") return goToSlide(0);
    if (key === "End") return goToSlide(last);
    return false;
  }

  function deleteSelected(el: HTMLElement): void {
    const target = targetOrExplain(el);
    if (!target) return;
    const previousTag = el.localName;
    // Asked BEFORE anything is touched: deleting one of N loop instances
    // deletes the line that renders all of them.
    void guardShared(
      el,
      "deleting it",
      async () => {
        // Optimistic: swap the element for a placeholder comment now, restore it
        // if the companion write fails. The comment holds the slot without
        // counting as an element child, so sibling domPaths stay valid.
        const placeholder = document.createComment("froede-deleted");
        deselect();
        clearHover();
        el.replaceWith(placeholder);
        const ok = await save(el, { kind: "froede-delete", target, previousTag }, () =>
          placeholder.replaceWith(el),
        );
        if (ok) placeholder.remove();
      },
      () => {},
      false,
    );
  }

  // ---- select / click ------------------------------------------------------

  function onClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (textEdit) return;
    const picked = selectableEl(event.target);
    if (!picked) {
      if (deck) deselect(); // a click on the bare slide
      return;
    }
    // One click selects AND leaves the cursor where it landed, ready to type.
    const owner = textOwner(picked);
    const target = owner && targetOrExplain(owner);
    if (owner && target) {
      select(owner);
      if (selectedEl === owner) startTextEdit(owner, target, event);
    } else select(picked);
  }

  function onMouseDown(event: MouseEvent): void {
    suppressClick = false;
    if (textEdit) {
      if (!textEdit.el.contains(event.target as Node)) textEdit.commit();
      return;
    }
    if (event.button !== 0 || !(event.target instanceof Node)) return;
    if (selectedEl?.contains(event.target)) startMove(event, selectedEl);
    else {
      // Pressing on something and dragging moves it in one go, without
      // selecting it first. A press that does not move is a click (below).
      const el = selectableEl(event.target);
      if (el) startMove(event, el);
      if (deck?.kind === "single") event.preventDefault();
    }
  }

  function select(el: HTMLElement): void {
    if (selectedEl === el) return;
    const target = targetOrExplain(el);
    if (!target) return;
    deselect(false);
    clearHover();
    selectedEl = el;
    el.classList.add("froede-selected");
    showSelection(el, target);
  }

  function deselect(showSlide = true): void {
    void flushNudge();
    selectedEl?.classList.remove("froede-selected");
    selectedEl = null;
    froedeToolbar.letGo();
    for (const piece of overlay) piece.remove();
    overlay = [];
    reposition = null;
    if (showSlide) showSlidePanel();
  }

  function selectParent(): void {
    const parent = selectableEl(selectedEl?.parentElement ?? null);
    if (parent) select(parent);
    else froedeUi.toast(t("froede: there is nothing bigger around it to select"));
  }

  // ---- moving ----------------------------------------------------------------

  interface Mover {
    el: HTMLElement;
    basis: NonNullable<ReturnType<typeof froedeGeometry.basisOf>>;
    /** Places it this far from where it started, in its own pixels. */
    place(x: number, y: number): void;
    /** Writes the new place to the file. */
    commit(): void;
    revert(): void;
  }

  /**
   * What moves when you drag `el`. Words inside a sentence have no position of
   * their own, so they take their block along; a link or badge standing alone
   * only needs a box of its own.
   */
  function movable(el: HTMLElement): { el: HTMLElement; needsBox: boolean } {
    const replaced = /^(IMG|VIDEO|CANVAS|svg)$/i.test(el.tagName);
    if (replaced || getComputedStyle(el).display !== "inline") return { el, needsBox: false };
    const parent = selectableEl(el.parentElement);
    if (parent && hasOwnText(parent)) return movable(parent);
    return { el, needsBox: true };
  }

  function createMover(from: HTMLElement): Mover | null {
    const { el, needsBox } = movable(from);
    const target = targetOrExplain(el);
    if (!target) return null;
    const { restore } = froedeGeometry;
    const previous = {
      translate: el.style.getPropertyValue("translate"),
      display: el.style.getPropertyValue("display"),
    };
    const revert = (): void => {
      restore(el, "translate", previous.translate);
      if (needsBox) restore(el, "display", previous.display);
      reposition?.();
    };
    if (needsBox) el.style.setProperty("display", "inline-block");
    const base = froedeGeometry.readTranslate(el);
    const basis = froedeGeometry.basisOf(el);
    if (!basis) {
      revert();
      froedeUi.toast(t("froede: this piece cannot be moved, its layout or an animation holds it"), "bad");
      return null;
    }
    return {
      el,
      basis,
      place(x, y) {
        el.style.setProperty("translate", froedeGeometry.formatTranslate(base, x, y));
        reposition?.();
      },
      commit() {
        const style: FroedeStyleEdits = { translate: el.style.getPropertyValue("translate") };
        const previousStyle: FroedeStyleEdits = { translate: previous.translate };
        if (needsBox) {
          style.display = "inline-block";
          previousStyle.display = previous.display;
        }
        // The browser shortens `10px 0px` to `10px`; the file gets both axes.
        if (!/\s/.test(style.translate!.replace(/calc\([^)]*\)/g, "c"))) style.translate += " 0px";
        saveStyle(el, target, style, previousStyle, revert);
      },
      revert,
    };
  }

  function startMove(event: MouseEvent, from: HTMLElement): void {
    event.preventDefault();
    event.stopImmediatePropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let mover: Mover | null = null;
    let snapTargets: SnapBox[] = [];
    let transition = "";

    const begin = (): boolean => {
      void flushNudge();
      mover = createMover(from);
      if (!mover) {
        drag = null;
        suppressClick = true;
        return false;
      }
      if (selectedEl !== mover.el) select(mover.el);
      clearHover();
      transition = mover.el.style.getPropertyValue("transition");
      mover.el.style.setProperty("transition", "none");
      // Measured once: none of the candidates can move while we drag, so there
      // is no reason to re-measure the DOM on every frame.
      snapTargets = collectSnapTargets(mover.el);
      return true;
    };

    drag = {
      move(e) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        // Straight-line distance, not |dx|+|dy|: the sum trips at 2px+2px of
        // diagonal tremor, which is still firmly "this was a click".
        if (!mover && (Math.hypot(dx, dy) < DRAG_DEAD_ZONE || !begin())) return;
        const m = mover!;
        // Shift locks to the axis being dragged further, like the resize handles.
        const lockY = e.shiftKey && Math.abs(dx) >= Math.abs(dy);
        const lockX = e.shiftKey && !lockY;
        let sx = lockX ? 0 : dx;
        let sy = lockY ? 0 : dy;
        const put = (): void => {
          const local = froedeGeometry.toLocal(m.basis, sx, sy);
          m.place(local.x, local.y);
        };
        put();

        // Align against the OTHER elements on screen (their edges and centres),
        // like Figma, plus the parent's inner box. The guide is drawn spanning
        // both, so it is obvious WHO it is lining up with. Alt = no snapping.
        let guideX: SnapHit | null = null;
        let guideY: SnapHit | null = null;
        if (!e.altKey) {
          const r = m.el.getBoundingClientRect();
          if (!lockX) guideX = bestSnap(edges(r, "x"), snapTargets, "x", SNAP);
          if (!lockY) guideY = bestSnap(edges(r, "y"), snapTargets, "y", SNAP);
          if (guideX || guideY) {
            sx += guideX?.delta ?? 0;
            sy += guideY?.delta ?? 0;
            put();
          }
        }
        showGuides(guideX, guideY);
      },
      up(e) {
        hideGuides();
        if (!mover) return; // it was a click, not a drag - leave selection alone
        froedeGeometry.restore(mover.el, "transition", transition);
        suppressClick = true;
        // Crossing the dead zone and drifting back is still a click. The entry
        // check alone left the drag latched on, so a tremor wrote its residue.
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_DEAD_ZONE) mover.revert();
        else mover.commit();
        refreshPanel();
      },
    };
  }

  let nudging: { mover: Mover; x: number; y: number; timer: number } | null = null;

  /** Arrow keys move by whole pixels of the file, and save once you stop. */
  function nudge(x: number, y: number): void {
    if (!selectedEl) return;
    if (!nudging) {
      const mover = createMover(selectedEl);
      if (!mover) return;
      if (mover.el !== selectedEl) select(mover.el);
      nudging = { mover, x: 0, y: 0, timer: 0 };
    }
    nudging.x += x;
    nudging.y += y;
    nudging.mover.place(nudging.x, nudging.y);
    clearTimeout(nudging.timer);
    nudging.timer = window.setTimeout(() => void flushNudge(), 500);
  }

  let lastSave: Promise<unknown> = Promise.resolve();

  function flushNudge(): Promise<unknown> {
    if (nudging) {
      const { mover, x, y, timer } = nudging;
      nudging = null;
      clearTimeout(timer);
      if (x === 0 && y === 0) mover.revert();
      else mover.commit();
      refreshPanel();
    }
    return lastSave;
  }

  // ---- smart alignment ------------------------------------------------------

  interface SnapBox {
    left: number;
    right: number;
    top: number;
    bottom: number;
    cx: number;
    cy: number;
  }

  /**
   * Boxes worth aligning to, measured ONCE when a drag begins. Measuring in
   * every mousemove would force a full layout per frame; nothing here moves
   * while dragging anyway. Only what is on screen counts, which is also the
   * only thing the user can see themselves lining up with.
   */
  function collectSnapTargets(moving: HTMLElement): SnapBox[] {
    const boxes: SnapBox[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const push = (left: number, top: number, width: number, height: number): void => {
      boxes.push({
        left,
        top,
        right: left + width,
        bottom: top + height,
        cx: left + width / 2,
        cy: top + height / 2,
      });
    };
    const pushInner = (box: Element): void => {
      const r = box.getBoundingClientRect();
      const cs = getComputedStyle(box);
      const scale = r.width / ((box as HTMLElement).offsetWidth || r.width || 1);
      const pad = (side: string): number =>
        (parseFloat(cs.getPropertyValue(`padding-${side}`)) || 0) * scale;
      push(
        r.left + pad("left"),
        r.top + pad("top"),
        r.width - pad("left") - pad("right"),
        r.height - pad("top") - pad("bottom"),
      );
    };

    // The parent's INNER box (padding excluded) is what people align to most
    // of the time, so it goes in first; on a deck, the slide itself too.
    if (moving.parentElement) pushInner(moving.parentElement);
    const slide = deck?.kind === "single" ? deck.slides[activeSlide] : undefined;
    if (slide) {
      const r = slide.getBoundingClientRect();
      push(r.left, r.top, r.width, r.height);
    }

    for (const el of (slide ?? document.body).querySelectorAll<HTMLElement>("*")) {
      if (boxes.length > 400) break; // hard cap; this runs per drag, not per frame
      if (el === moving || el.contains(moving) || moving.contains(el)) continue;
      if (el instanceof SVGElement && el.ownerSVGElement) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) continue;
      push(r.left, r.top, r.width, r.height);
    }
    return boxes;
  }

  interface SnapHit {
    /** How far to shift the element so it lands on the guide. */
    delta: number;
    /** Where the guide line sits, in viewport coordinates. */
    at: number;
    /** Span of the line, so it visibly connects BOTH elements. */
    from: number;
    to: number;
  }

  interface MovingEdges {
    start: number;
    end: number;
    centre: number;
    crossStart: number;
    crossEnd: number;
  }

  function edges(r: DOMRect, axis: "x" | "y"): MovingEdges {
    return axis === "x"
      ? { start: r.left, end: r.right, centre: r.left + r.width / 2, crossStart: r.top, crossEnd: r.bottom }
      : { start: r.top, end: r.bottom, centre: r.top + r.height / 2, crossStart: r.left, crossEnd: r.right };
  }

  /** Best alignment on one axis: our edges/centre against every candidate. */
  function bestSnap(
    moving: MovingEdges,
    targets: SnapBox[],
    axis: "x" | "y",
    tolerance: number,
  ): SnapHit | null {
    let best: SnapHit | null = null;
    for (const box of targets) {
      const tStart = axis === "x" ? box.left : box.top;
      const tEnd = axis === "x" ? box.right : box.bottom;
      const tCentre = axis === "x" ? box.cx : box.cy;
      const crossStart = axis === "x" ? box.top : box.left;
      const crossEnd = axis === "x" ? box.bottom : box.right;
      // Edge-to-edge both ways, plus centre-to-centre: the same pairs Figma
      // offers, which is what makes the snapping feel predictable.
      const pairs: Array<[number, number]> = [
        [moving.start, tStart],
        [moving.start, tEnd],
        [moving.end, tEnd],
        [moving.end, tStart],
        [moving.centre, tCentre],
      ];
      for (const [mine, theirs] of pairs) {
        const delta = theirs - mine;
        if (Math.abs(delta) > tolerance) continue;
        if (best && Math.abs(delta) >= Math.abs(best.delta)) continue;
        best = {
          delta,
          at: theirs,
          from: Math.min(crossStart, moving.crossStart),
          to: Math.max(crossEnd, moving.crossEnd),
        };
      }
    }
    return best;
  }

  let guides: { v: HTMLElement; h: HTMLElement } | null = null;

  function showGuides(x: SnapHit | null, y: SnapHit | null): void {
    if (!guides) {
      const line = (name: string): HTMLElement => {
        const el = document.createElement("div");
        el.className = `guide ${name}`;
        froedeUi.add(el);
        return el;
      };
      guides = { v: line("v"), h: line("h") };
    }
    const { v, h } = guides;
    v.style.display = x ? "block" : "none";
    if (x) {
      v.style.left = `${x.at}px`;
      v.style.top = `${x.from}px`;
      v.style.height = `${Math.max(1, x.to - x.from)}px`;
    }
    h.style.display = y ? "block" : "none";
    if (y) {
      h.style.top = `${y.at}px`;
      h.style.left = `${y.from}px`;
      h.style.width = `${Math.max(1, y.to - y.from)}px`;
    }
  }

  function hideGuides(): void {
    guides?.v.remove();
    guides?.h.remove();
    guides = null;
  }

  // ---- selection: handles and property panel ---------------------------------

  /** Pieces of UI that belong to the current selection. */
  let overlay: HTMLElement[] = [];
  let reposition: (() => void) | null = null;

  function onViewChange(): void {
    reposition?.();
    if (deck?.kind === "scroll") syncSlide();
  }

  function onResize(): void {
    if (deck) applyFrame();
    reposition?.();
  }

  /** The deck keeps its panel in a column of its own; a page has it float. */
  function docked(): boolean {
    return document.documentElement.classList.contains("froede-framed");
  }

  /** Whether the full panel is open next to the bar (the "..." button). */
  let panelOpen = false;

  function showSelection(el: HTMLElement, target: FroedeEditTarget): void {
    const corners: Corner[] = ["nw", "ne", "sw", "se"];
    const handles = corners.map((corner) => {
      const handle = document.createElement("div");
      handle.className = `handle ${corner}`;
      froedeUi.on(handle, "mousedown", (e) => startResize(e, el, target, corner));
      froedeUi.add(handle);
      return handle;
    });
    const bar = froedeToolbar.create(barSpec(el, target));
    froedeUi.add(bar.el);
    // A deck keeps the full panel in its column; a page opens it on request.
    const panel = docked() || panelOpen ? buildPanel(el, target) : null;
    if (panel) froedeUi.add(panel);
    overlay = [...handles, bar.el, ...(panel ? [panel] : [])];
    reposition = () => {
      const r = el.getBoundingClientRect();
      // On something small they would sit on the very text being resized.
      const out = Math.min(r.width, r.height) < 40 ? 7 : 0;
      const spots = [
        [r.left - out, r.top - out],
        [r.right + out, r.top - out],
        [r.left - out, r.bottom + out],
        [r.right + out, r.bottom + out],
      ];
      syncFields(el);
      handles.forEach((handle, i) => {
        handle.style.left = `${spots[i]![0]! - 5}px`;
        handle.style.top = `${spots[i]![1]! - 5}px`;
      });
      const min = deck && strip && !stripHidden ? strip.width + 8 : 8;
      const placed = bar.place(
        r,
        { left: min, right: innerWidth - (docked() ? PANEL_WIDTH : 0) - 8, top: 8, bottom: innerHeight - 8 },
        drag !== null,
      );
      if (!panel || docked()) return;
      const { offsetWidth: width, offsetHeight: height } = panel;
      // Beside it if there is room, where it hides the least of the page;
      // under or over it otherwise, never on the bar.
      let top = Math.min(r.top, innerHeight - height - 8);
      // The bar can be wider than the piece: the panel then starts where the bar ends.
      const level = top < placed.bottom && top + height > placed.top;
      const right = (level ? Math.max(r.right, placed.right) : r.right) + 14;
      const left = (level ? Math.min(r.left, placed.left) : r.left) - width - 14;
      const beside = right + width < innerWidth - 8 ? right : left > min ? left : null;
      if (beside === null) {
        const below = (placed.side === "below" ? placed.bottom : r.bottom) + 12;
        const over = (placed.side === "above" ? placed.top : r.top) - height - 12;
        top = below + height < innerHeight - 8 ? below : over;
      }
      panel.style.left = `${beside ?? Math.max(min, Math.min(r.left, innerWidth - width - 16))}px`;
      panel.style.top = `${Math.max(8, top)}px`;
    };
    reposition();
  }

  const BLOCKED_STYLES = /^(IMG|VIDEO|CANVAS|IFRAME|AUDIO)$/;

  /** What the small bar offers for this element: only what applies to it. */
  function barSpec(el: HTMLElement, target: FroedeEditTarget): Parameters<typeof froedeToolbar.create>[0] {
    const computed = getComputedStyle(el);
    const drawing = el instanceof SVGElement;
    const textual = !drawing && !BLOCKED_STYLES.test(el.tagName);
    const spec: Parameters<typeof froedeToolbar.create>[0] = {
      piece: el,
      remove: () => deleteSelected(el),
      grip(event) {
        textEdit?.commit();
        startMove(event, el);
      },
    };
    if (textual) {
      const previousSize = el.style.getPropertyValue("font-size");
      spec.size = {
        value: Math.round(parseFloat(computed.fontSize) || 16),
        set(px, final) {
          if (!final) {
            el.style.setProperty("font-size", `${px}px`);
            reposition?.();
          } else commitStyle(el, target, "fontSize", `${px}px`, previousSize);
        },
      };
      spec.bold = {
        on: parseInt(computed.fontWeight, 10) >= 600,
        toggle: () =>
          commitStyle(el, target, "fontWeight", parseInt(computed.fontWeight, 10) >= 600 ? "normal" : "bold"),
      };
      spec.text = colorSpec(el, target, "color");
      const aligned = computed.textAlign;
      spec.align = {
        value: aligned === "center" ? "center" : aligned === "right" || aligned === "end" ? "right" : "left",
        set: (value) => commitStyle(el, target, "textAlign", value),
      };
    }
    if (!BLOCKED_STYLES.test(el.tagName) || el.tagName === "IMG") spec.fill = colorSpec(el, target, "backgroundColor");
    if (el.tagName === "A") {
      spec.link = { value: el.getAttribute("href") ?? "", set: (v) => commitAttrValue(el, target, "href", v) };
    }
    if (el.tagName === "IMG") {
      spec.image = { value: el.getAttribute("src") ?? "", set: (v) => commitAttrValue(el, target, "src", v) };
    }
    if (!isReactPage()) spec.duplicate = () => duplicateSelected(el);
    if (!docked()) {
      spec.more = {
        open: panelOpen,
        toggle() {
          panelOpen = !panelOpen;
          refreshPanel();
        },
      };
    }
    return spec;
  }

  function colorSpec(
    el: HTMLElement,
    target: FroedeEditTarget,
    key: "color" | "backgroundColor",
  ): NonNullable<Parameters<typeof froedeToolbar.create>[0]["text"]> {
    const property = cssPropFor(key);
    const current = getComputedStyle(el).getPropertyValue(property);
    const previous = el.style.getPropertyValue(property);
    return {
      value: toHex(current),
      none: isTransparent(current),
      live: (value) => el.style.setProperty(property, value),
      commit: (value) => commitStyle(el, target, key, value, previous),
    };
  }

  /** Puts a copy of the selected piece right after it, and selects the copy. */
  function duplicateSelected(el: HTMLElement): void {
    const target = targetOrExplain(el);
    if (!target) return;
    deselect();
    clearHover();
    const copy = el.cloneNode(true) as HTMLElement;
    for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
      node.classList.remove("froede-selected", "froede-hover", "froede-editing", "froede-ok", "froede-err");
      if (node.getAttribute("class") === "") node.removeAttribute("class");
    }
    el.after(copy);
    void (async () => {
      const ok = await save(el, { kind: "froede-duplicate", target, previousTag: el.localName }, () =>
        copy.remove(),
      );
      if (ok) select(copy);
    })();
  }

  function refreshPanel(): void {
    const el = selectedEl;
    const target = el && resolveTarget(el);
    if (!el || !target) return;
    for (const piece of overlay) piece.remove();
    showSelection(el, target);
  }

  /** With nothing selected, the column is about the slide itself. */
  function showSlidePanel(): void {
    const slide = deck?.slides[activeSlide];
    if (!slide || !docked() || selectedEl) return;
    for (const piece of overlay) piece.remove();
    overlay = [];
    const target = resolveTarget(slide);
    const panel = newPanel(t("Slide {n} of {m}", { n: activeSlide + 1, m: deck!.slides.length }));
    if (target) panel.append(colorSection(slide, target));
    const tips = document.createElement("ul");
    tips.className = "tips";
    tips.innerHTML = `
      <li>${t("<b>Click</b> to select and type, <b>drag</b> to move")}</li>
      <li>${t("<b>Esc</b> leaves the text, <b>Esc</b> again lets go")}</li>
      <li>${t("<b>Ctrl+Z</b> undoes the last change")}</li>`;
    panel.append(tips);
    froedeUi.add(panel);
    overlay = [panel];
  }

  function toHex(color: string): string {
    if (color.startsWith("#")) return color;
    const nums = color.match(/\d+(\.\d+)?/g);
    if (!nums || nums.length < 3) return "#000000";
    return (
      "#" +
      nums
        .slice(0, 3)
        .map((n) => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, "0"))
        .join("")
    );
  }

  function isTransparent(color: string): boolean {
    return color === "transparent" || /^rgba\(.*,\s*0\)$|\/\s*0%?\s*\)$/.test(color);
  }

  function cssPropFor(key: string): string {
    return key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
  }

  function newPanel(title: string, ...buttons: HTMLElement[]): HTMLElement {
    const panel = document.createElement("div");
    panel.className = docked() ? "panel docked" : "panel";
    const header = document.createElement("header");
    const name = document.createElement("b");
    name.textContent = title;
    name.style.flex = "1";
    header.append(name, ...buttons);
    panel.append(header);
    return panel;
  }

  function section(title: string, ...fields: HTMLElement[]): HTMLElement {
    const el = document.createElement("section");
    const h = document.createElement("h4");
    h.textContent = t(title);
    el.append(h);
    for (let i = 0; i < fields.length; i += 2) {
      const row = document.createElement("div");
      row.className = "row";
      row.append(...fields.slice(i, i + 2));
      el.append(row);
    }
    return el;
  }

  function field(
    label: string,
    type: "number" | "color" | "checkbox" | "text",
    value: string,
    change: (input: HTMLInputElement) => void,
    live?: (input: HTMLInputElement) => void,
  ): HTMLElement {
    const el = document.createElement("label");
    el.className = type === "text" ? "field wide" : "field";
    const name = document.createElement("span");
    name.textContent = t(label);
    const input = document.createElement("input");
    input.type = type;
    input.name = label.toLowerCase();
    if (type === "checkbox") input.checked = value === "true";
    else input.value = value;
    input.addEventListener("change", () => change(input));
    if (live) input.addEventListener("input", () => live(input));
    el.append(name, input);
    return el;
  }

  function colorSection(el: HTMLElement, target: FroedeEditTarget): HTMLElement {
    const computed = getComputedStyle(el);
    const color = (label: string, key: "color" | "backgroundColor"): HTMLElement => {
      const property = cssPropFor(key);
      const current = computed.getPropertyValue(property);
      const previous = el.style.getPropertyValue(property);
      const made = field(
        label,
        "color",
        toHex(current),
        (input) => commitStyle(el, target, key, input.value, previous),
        (input) => {
          input.classList.remove("none");
          el.style.setProperty(property, input.value);
        },
      );
      if (isTransparent(current)) made.querySelector("input")!.classList.add("none");
      return made;
    };
    return section("Color", color("Text", "color"), color("Fill", "backgroundColor"));
  }

  function buildPanel(el: HTMLElement, target: FroedeEditTarget): HTMLElement {
    const computed = getComputedStyle(el);
    const size = froedeGeometry.ownSize(el);
    const px = (value: string, fallback = 0): string => String(Math.round(parseFloat(value) || fallback));
    const number = (label: string, key: string, value: string): HTMLElement =>
      field(label, "number", value, (input) => {
        const n = Number(input.value);
        if (input.value === "" || !Number.isFinite(n) || n < 0) {
          input.value = value;
          froedeUi.toast(t("froede: that is not a valid size"), "bad");
          return;
        }
        commitStyle(el, target, key, `${Math.round(n)}px`);
      });

    const panel = newPanel(
      `<${el.localName}>`,
      froedeUi.button(t("Select what is around it (Shift+Enter)"), "parent", selectParent),
      froedeUi.button(t("Deselect (Esc)"), "close", () => deselect()),
    );
    const place = placeSection(el);
    if (place) panel.append(place);
    panel.append(
      section(
        "Size",
        number("W", "width", String(Math.round(size.width))),
        number("H", "height", String(Math.round(size.height))),
      ),
      colorSection(el, target),
    );
    if (!(el instanceof SVGElement) && el.tagName !== "IMG") {
      panel.append(
        section(
          "Type",
          number("Size", "fontSize", px(computed.fontSize, 16)),
          field("Bold", "checkbox", String(parseInt(computed.fontWeight, 10) >= 600), (input) =>
            commitStyle(el, target, "fontWeight", input.checked ? "bold" : "normal"),
          ),
        ),
      );
    }
    panel.append(
      section(
        "Spacing",
        number("Pad", "padding", px(computed.paddingTop)),
        number("Gap", "margin", px(computed.marginTop)),
      ),
    );
    const attributes = relevantAttrs(el);
    if (attributes.length > 0) {
      const fields = attributes.map((name) =>
        field(name, "text", el.getAttribute(name) ?? "", (input) =>
          commitAttr(el, target, name, input),
        ),
      );
      const box = section("Attributes");
      for (const f of fields) {
        const row = document.createElement("div");
        row.className = "row";
        row.append(f);
        box.append(row);
      }
      panel.append(box);
    }
    return panel;
  }

  /** Where the piece sits on its slide, in the slide's own pixels. */
  function placeOf(el: HTMLElement): { x: number; y: number; scale: number } | null {
    const slide = deck?.kind === "single" ? deck.slides[activeSlide] : undefined;
    if (!slide) return null;
    const box = slide.getBoundingClientRect();
    const scale = box.width / (slide.offsetWidth || box.width);
    const r = el.getBoundingClientRect();
    return { x: (r.left - box.left) / scale, y: (r.top - box.top) / scale, scale };
  }

  /** Keeps the numbers in step with the mouse while something is dragged. */
  function syncFields(el: HTMLElement): void {
    if (!drag && !nudging) return;
    const panel = overlay.at(-1);
    const size = froedeGeometry.ownSize(el);
    const values: Record<string, number | undefined> = {
      ...placeOf(el),
      w: size.width,
      h: size.height,
    };
    for (const name of ["x", "y", "w", "h"]) {
      const input = panel?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (input && values[name] !== undefined) input.value = String(Math.round(values[name]));
    }
  }

  function placeSection(el: HTMLElement): HTMLElement | null {
    const now = placeOf(el);
    if (!now) return null;
    const { scale } = now;
    const axis = (label: string, key: "x" | "y"): HTMLElement =>
      field(label, "number", String(Math.round(now[key])), (input) => {
        const n = Number(input.value);
        const mover = input.value !== "" && Number.isFinite(n) ? createMover(el) : null;
        if (!mover) {
          input.value = String(Math.round(now[key]));
          return;
        }
        const d = (n - now[key]) * scale;
        const local = froedeGeometry.toLocal(mover.basis, key === "x" ? d : 0, key === "y" ? d : 0);
        mover.place(local.x, local.y);
        mover.commit();
        refreshPanel();
      });
    return section("Place", axis("X", "x"), axis("Y", "y"));
  }

  /** Which allowlisted attributes make sense to offer for this element. */
  function relevantAttrs(el: HTMLElement): FroedeAttrName[] {
    const attrs: FroedeAttrName[] = [];
    const tag = el.tagName;
    if (tag === "A") attrs.push("href");
    if (tag === "IMG") attrs.push("src", "alt");
    if (tag === "INPUT" || tag === "TEXTAREA") attrs.push("placeholder");
    for (const extra of ["title", "alt", "href", "placeholder", "src"] as const) {
      if (!attrs.includes(extra) && el.hasAttribute(extra)) attrs.push(extra);
    }
    return attrs;
  }

  function commitAttr(
    el: HTMLElement,
    target: FroedeEditTarget,
    name: FroedeAttrName,
    input: HTMLInputElement,
  ): void {
    commitAttrValue(el, target, name, input.value, (previous) => {
      input.value = previous;
    });
  }

  function commitAttrValue(
    el: HTMLElement,
    target: FroedeEditTarget,
    name: FroedeAttrName,
    newValue: string,
    onRevert?: (previous: string) => void,
  ): void {
    const previousValue = el.getAttribute(name) ?? "";
    if (newValue === previousValue) return;
    el.setAttribute(name, newValue);
    const revert = (): void => {
      if (previousValue) el.setAttribute(name, previousValue);
      else el.removeAttribute(name);
      onRevert?.(previousValue);
      refreshPanel();
    };
    void guardShared(
      el,
      `this ${name} change`,
      (onlyInstance) => {
        lastSave = save(
          el,
          { kind: "froede-write-attr", target, name, previousValue, newValue, onlyInstance },
          revert,
        );
      },
      revert,
    );
  }

  function commitStyle(
    el: HTMLElement,
    target: FroedeEditTarget,
    key: string,
    value: string,
    previous = el.style.getPropertyValue(cssPropFor(key)),
  ): void {
    const property = cssPropFor(key);
    el.style.setProperty(property, value);
    saveStyle(el, target, { [key]: value }, { [key]: previous }, () => {
      froedeGeometry.restore(el, property, previous);
      refreshPanel();
    });
    refreshPanel();
  }

  function saveStyle(
    el: HTMLElement,
    target: FroedeEditTarget,
    style: FroedeStyleEdits,
    previousStyle: FroedeStyleEdits,
    revert: () => void,
  ): void {
    void guardShared(
      el,
      "this style change",
      (onlyInstance) => {
        lastSave = save(
          el,
          { kind: "froede-write-style", target, previousStyle, style, onlyInstance },
          revert,
        );
      },
      revert,
    );
  }

  // ---- resizing ----------------------------------------------------------------

  const MAX_MIN_PROPS = ["maxWidth", "maxHeight", "minWidth", "minHeight"] as const;

  function startResize(
    event: MouseEvent,
    el: HTMLElement,
    target: FroedeEditTarget,
    corner: Corner,
  ): void {
    event.preventDefault();
    void flushNudge();
    const { restore, ownSize } = froedeGeometry;
    const start = ownSize(el);
    const basis = froedeGeometry.basisOf(el) ?? { ax: 1, ay: 0, bx: 0, by: 1 };
    const startX = event.clientX;
    const startY = event.clientY;
    const previousWidth = el.style.getPropertyValue("width");
    const previousHeight = el.style.getPropertyValue("height");
    const transition = el.style.getPropertyValue("transition");
    const growX = corner === "ne" || corner === "se" ? 1 : -1;
    const growY = corner === "sw" || corner === "se" ? 1 : -1;
    let resized = false;

    // If a CSS class already caps this element (e.g. `.lead { max-width }`),
    // an inline width/height alone gets silently overridden by the cascade -
    // dragging looks like it "only works in one direction". Neutralize any
    // constraint that isn't already permissive, alongside the resize.
    const computed = getComputedStyle(el);
    const freeValue: Record<(typeof MAX_MIN_PROPS)[number], string> = {
      maxWidth: "none",
      maxHeight: "none",
      minWidth: "0px",
      minHeight: "0px",
    };
    const constraints = MAX_MIN_PROPS.filter((prop) => {
      const current = computed[prop];
      return prop.startsWith("max") ? current !== "none" : parseFloat(current) > 0;
    });
    const previousConstraint = new Map(
      constraints.map((prop) => [prop, el.style.getPropertyValue(cssPropFor(prop))]),
    );
    const revert = (): void => {
      restore(el, "width", previousWidth);
      restore(el, "height", previousHeight);
      for (const [prop, value] of previousConstraint) restore(el, cssPropFor(prop), value);
      refreshPanel();
    };

    drag = {
      move(e) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        // Same dead zone as drag-to-move. Without it, a click that merely
        // grazes a handle serialized the element's MEASURED box as a fixed
        // width/height in px, freezing a fluid (grid/Tailwind) block.
        if (!resized && Math.hypot(dx, dy) < DRAG_DEAD_ZONE) return;
        resized = true;
        // Shift locks to whichever axis is dragging further, like Figma.
        const lockY = e.shiftKey && Math.abs(dx) >= Math.abs(dy);
        const lockX = e.shiftKey && !lockY;
        const local = froedeGeometry.toLocal(basis, lockX ? 0 : dx, lockY ? 0 : dy);
        el.style.setProperty("transition", "none");
        for (const prop of constraints) el.style.setProperty(cssPropFor(prop), freeValue[prop]);
        el.style.setProperty("width", `${Math.max(1, Math.round(start.width + local.x * growX))}px`);
        // Text keeps growing with its content instead of being frozen.
        if (!isTextBlock(el)) {
          el.style.setProperty("height", `${Math.max(1, Math.round(start.height + local.y * growY))}px`);
        }
        reposition?.();
      },
      up() {
        restore(el, "transition", transition);
        // Never write a size the user did not actually drag. The panel's W/H
        // are MEASURED values, so writing them back on a stray click is what
        // pinned fluid elements to px in the first place.
        if (!resized) return;
        suppressClick = true;

        // A hard px width is precisely what breaks a fluid layout on a phone,
        // so a page gets a share of its parent. A slide drawn at a fixed size
        // is measured in px everywhere else, and stays that way.
        const px = el.style.getPropertyValue("width");
        const share = fixedStage() ? null : froedeGeometry.widthAsPercent(el, parseFloat(px));
        const style: FroedeStyleEdits = { width: share ?? px };
        const previousStyle: FroedeStyleEdits = { width: previousWidth };
        el.style.setProperty("width", style.width!);
        if (!isTextBlock(el)) {
          style.height = el.style.getPropertyValue("height");
          previousStyle.height = previousHeight;
        }
        for (const [prop, value] of previousConstraint) {
          style[prop] = freeValue[prop];
          previousStyle[prop] = value;
        }
        saveStyle(el, target, style, previousStyle, revert);
        refreshPanel();
      },
    };
  }

  // ---- text editing (click and type) -----------------------------------------

  /** The child nodes of every element inside, to put them back as they were. */
  function snapshot(el: HTMLElement): () => void {
    const parents = [el, ...el.querySelectorAll("*")].map(
      (parent) => [parent, [...parent.childNodes]] as const,
    );
    const texts: Array<[Text, string]> = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      texts.push([node, node.data]);
    }
    return () => {
      for (const [node, data] of texts) if (node.data !== data) node.data = data;
      for (const [parent, children] of parents) parent.replaceChildren(...children);
    };
  }

  /** Consecutive text nodes: what the file sees as one stretch of text. */
  function textRuns(el: Element, skipComments: boolean): { nodes: Node[]; runs: Text[][] } {
    const nodes: Node[] = [];
    const runs: Text[][] = [];
    const visit = (parent: Node): void => {
      let run: Text[] | null = null;
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (!run) runs.push((run = []));
          run.push(child as Text);
          continue;
        }
        if (skipComments && child.nodeType === Node.COMMENT_NODE) continue;
        run = null;
        nodes.push(child);
        visit(child);
      }
    };
    visit(el);
    return { nodes, runs };
  }

  /** Puts the cursor where the pointer landed, or at the end if that is not in the text. */
  function placeCaret(el: HTMLElement, x: number, y: number): void {
    const selection = window.getSelection();
    if (!selection) return;
    const caret = document.caretRangeFromPoint(x, y);
    selection.removeAllRanges();
    if (caret && el.contains(caret.startContainer)) {
      caret.collapse(true);
      selection.addRange(caret);
    } else {
      selection.selectAllChildren(el);
      selection.collapseToEnd();
    }
  }

  /**
   * Double-clicking a word on Windows selects the space after it too, so typing
   * over it glued the next word on. The word alone is what was meant.
   */
  function trimWordSelection(): void {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!selection || !range || range.collapsed) return;
    const node = range.endContainer;
    if (!(node instanceof Text)) return;
    let end = range.endOffset;
    while (end > 0 && /[ \t\n\u00a0]/.test(node.data[end - 1]!) && !(node === range.startContainer && end <= range.startOffset + 1)) end--;
    if (end === range.endOffset) return;
    range.setEnd(node, end);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  const HOLDER = "\u200b";

  /**
   * Typing over a whole highlighted word makes the browser throw its tag away,
   * and the new word comes out plain. Here the tag stays and only its text
   * changes; a tag left with no text at all is dropped when saving.
   */
  function keepHighlight(event: InputEvent, root: HTMLElement): void {
    const inserts = /^insert(Text|ReplacementText|FromPaste)$/.test(event.inputType);
    if (!inserts && !event.inputType.startsWith("deleteContent")) return;
    const range = window.getSelection()?.getRangeAt(0);
    const node = range?.startContainer;
    if (!range || !(node instanceof Text)) return;
    const tag = node.parentElement;
    if (!tag || tag === root || !root.contains(tag) || tag.childNodes.length !== 1) return;
    if (range.collapsed) {
      // Rubbing it out letter by letter: only the last one matters.
      const last = event.inputType.endsWith("Backward") ? 1 : 0;
      if (inserts || node.length !== 1 || range.startOffset !== last) return;
      if (node.data === HOLDER) return;
    } else if (range.startOffset !== 0) return;
    // A double click on Windows takes the space after the word as well.
    else if (range.toString().trimEnd() !== node.data.trimEnd()) return;
    event.preventDefault();
    const typed = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
    node.data = (inserts ? typed.replace(/\s+/g, " ") : "") || HOLDER;
    window.getSelection()?.collapse(node, node.length);
  }

  /** Describes what the edited element holds now, in terms of what it held. */
  function contentTokens(
    el: HTMLElement,
    before: ReturnType<typeof textRuns>,
    originalTexts: string[],
    clean: (s: string) => string,
  ): FroedeContentToken[] {
    const tokens: FroedeContentToken[] = [];
    const emptied = (node: Node): boolean =>
      node.textContent === HOLDER && node.childNodes.length === 1;
    let pending: Text[] = [];
    let typed = "";
    const flush = (): void => {
      const text = pending.map((t) => t.data).join("") + typed;
      const keep = before.runs.findIndex(
        (run, i) => run[0] === pending[0] && originalTexts[i] === text,
      );
      if (keep !== -1) tokens.push({ text, keep });
      else if (text !== "") tokens.push({ text: clean(text) });
      pending = [];
      typed = "";
    };
    const visit = (parent: Node): void => {
      for (const child of parent.childNodes) {
        const index = before.nodes.indexOf(child);
        if (child.nodeType === Node.TEXT_NODE) pending.push(child as Text);
        else if (index !== -1 && emptied(child)) continue;
        else if (index !== -1) {
          flush();
          tokens.push({ open: index });
          visit(child);
          flush();
          tokens.push({ close: index });
        } else if (child.nodeName === "BR") typed += " ";
        else visit(child);
      }
    };
    visit(el);
    flush();
    return tokens;
  }

  function startTextEdit(el: HTMLElement, target: FroedeEditTarget, event: MouseEvent): void {
    const originalText = el.textContent ?? "";
    const rich = el.children.length > 0;
    const restoreContent = snapshot(el);
    const before = textRuns(el, target.kind === "react");
    const originalTexts = before.runs.map((run) => run.map((t) => t.data).join(""));
    // Typing a space at the end of a line makes the browser insert a no-break
    // one. Unless the text already had some, they are never on purpose.
    const clean = (s: string): string => {
      const text = originalText.includes(HOLDER) ? s : s.replaceAll(HOLDER, "");
      return originalText.includes("\u00a0") ? text : text.replace(/\u00a0/g, " ");
    };
    const onBeforeInput = (e: InputEvent): void => keepHighlight(e, el);

    el.classList.add("froede-editing");
    try {
      el.contentEditable = "plaintext-only";
    } catch {
      el.contentEditable = "true";
    }
    el.focus({ preventScroll: true });
    const selection = window.getSelection();
    placeCaret(el, event.clientX, event.clientY);
    if (rich) el.addEventListener("beforeinput", onBeforeInput);
    const regrow = (): void => reposition?.();
    el.addEventListener("input", regrow);

    const finish = (): void => {
      textEdit = null;
      el.removeEventListener("blur", commit, true);
      el.removeEventListener("beforeinput", onBeforeInput);
      el.removeEventListener("input", regrow);
      el.removeAttribute("contenteditable");
      el.classList.remove("froede-editing");
      selection?.removeAllRanges();
      el.blur();
      reposition?.();
    };
    const normalize = (s: string): string => s.replace(/\s+/g, " ").trim();
    const commit = (): void => {
      if (textEdit?.el !== el) return;
      finish();
      const newText = clean(el.textContent ?? "");
      if (normalize(newText) === normalize(originalText)) {
        restoreContent();
        return;
      }
      if (rich) {
        const tokens = contentTokens(el, before, originalTexts, clean);
        const message: FroedeRuntimeMessage = {
          kind: "froede-write-content",
          target,
          previousText: originalText,
          nodeCount: before.nodes.length,
          tokens,
        };
        void guardShared(
          el,
          "this text change",
          () => {
            lastSave = save(el, message, restoreContent);
          },
          restoreContent,
          false,
        );
        return;
      }
      void guardShared(
        el,
        "this text change",
        (onlyInstance) => {
          lastSave = save(
            el,
            { kind: "froede-write", target, previousText: originalText, newText, onlyInstance },
            restoreContent,
          );
        },
        restoreContent,
      );
    };
    textEdit = {
      el,
      commit,
      cancel() {
        finish();
        restoreContent();
      },
    };
    el.addEventListener("blur", commit, true);
  }

  function onEditKey(event: KeyboardEvent): void {
    event.stopImmediatePropagation();
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      textEdit?.commit();
    } else if (event.key === "Escape") {
      // Out of the text, keeping what was typed; the piece stays selected and
      // a second Esc lets go of it. Ctrl+Z is there for a change of mind.
      event.preventDefault();
      textEdit?.commit();
    }
  }

  // ---- slides -------------------------------------------------------------------

  let wantedSlide: number | null = null;
  let travelling = false;

  function canReorder(): boolean {
    return deck !== null && !isReactPage();
  }

  function openDeck(resumed?: Resume): void {
    const found = froedeDeck.find();
    if (!found) return;
    deck = found;
    const html = document.documentElement;
    // Entrances are finished at once: waiting two seconds for every title, or
    // catching it half way up, is no way to edit it.
    html.classList.add("froede-deck");
    froedeDeck.learnMarker(deck);
    activeSlide = froedeDeck.activeIndex(deck);
    strip = froedeSlides.create(
      deck,
      {
        goTo: (i) => void goToSlide(i),
        move: (i, to) => void slideOp("move", i, to),
        duplicate: (i) => void slideOp("duplicate", i),
        remove: (i) => void slideOp("delete", i),
        undo: () => void stepHistory("froede-undo"),
        redo: () => void stepHistory("froede-redo"),
        hide: setStripHidden,
        drag(move, up) {
          drag = { move, up };
        },
      },
      canReorder(),
    );
    strip.setNote(null);
    strip.setHidden(stripHidden);
    applyFrame();
    strip.rebuild();
    strip.mark(activeSlide);
    redrawWhenSettled();
    showSlidePanel();

    slideWatcher = new MutationObserver(() => requestAnimationFrame(syncSlide));
    for (const slide of deck.slides) {
      slideWatcher.observe(slide, {
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "aria-hidden"],
      });
    }
    const { slide } = resumed ?? {};
    const focusList = resumed?.focusList;
    if (slide !== undefined && slide !== activeSlide) goToSlide(slide, focusList);
    else if (focusList) strip.focusRow(activeSlide);
  }

  let settleTimer = 0;

  /** Scripts that count up or type a text may still be at it when it is drawn. */
  function redrawWhenSettled(): void {
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      if (drag) redrawWhenSettled();
      else strip?.redraw(activeSlide);
    }, 2500);
  }

  function closeDeck(): void {
    clearTimeout(settleTimer);
    slideWatcher?.disconnect();
    slideWatcher = null;
    strip?.destroy();
    strip = null;
    deck = null;
    activeSlide = -1;
    for (const piece of overlay) piece.remove();
    overlay = [];
    froedeDeck.forgetStyles();
    froedeUi.setStage(0, 0);
    document.documentElement.classList.remove("froede-deck", "froede-framed", "froede-scrolling");
    for (const name of ["--froede-x", "--froede-y", "--froede-scale"]) {
      document.documentElement.style.removeProperty(name);
    }
    if (document.documentElement.getAttribute("style") === "") {
      document.documentElement.removeAttribute("style");
    }
  }

  function setStripHidden(hidden: boolean): void {
    stripHidden = hidden;
    strip?.setHidden(hidden);
    applyFrame();
    remember();
    showDepth(undoDepth, redoDepth);
    if (selectedEl) refreshPanel();
    else showSlidePanel();
  }

  /**
   * Makes room for the two columns by shrinking the page, so that nothing of
   * the slide ends up underneath them. The page does not find out: its window
   * still measures the same, only its body is drawn smaller.
   */
  function applyFrame(): void {
    if (!deck || !strip) return;
    const html = document.documentElement;
    if (deck.kind === "scroll") {
      html.classList.toggle("froede-scrolling", !stripHidden);
      return;
    }
    froedeUi.setStage(stripHidden ? 0 : strip.width, innerWidth >= 700 ? PANEL_WIDTH : 0);
    const put = (x: number, y: number, scale: number): void => {
      frame = { x, y, scale };
      html.style.setProperty("--froede-x", `${x}px`);
      html.style.setProperty("--froede-y", `${y}px`);
      html.style.setProperty("--froede-scale", String(scale));
    };
    put(0, 0, 1);
    html.classList.add("froede-framed");
    const slide = deck.slides[activeSlide];
    const r = slide?.getBoundingClientRect();
    const left = stripHidden ? 0 : strip.width;
    const width = innerWidth - left - PANEL_WIDTH - FRAME_MARGIN * 2;
    const height = innerHeight - FRAME_MARGIN * 2;
    if (!r || r.width < 2 || width < 240) {
      html.classList.remove("froede-framed");
      return;
    }
    const scale = Math.min(1, width / r.width, height / r.height);
    const x = left + FRAME_MARGIN + (width - r.width * scale) / 2 - r.left * scale;
    const y = FRAME_MARGIN + (height - r.height * scale) / 2 - r.top * scale;
    put(x, y, scale);
    const now = slide!.getBoundingClientRect();
    if (Math.abs(now.width - r.width * scale) > 4 || Math.abs(now.left - (r.left * scale + x)) > 4) {
      // This page does not take being shrunk: better covered than distorted.
      html.classList.remove("froede-framed");
    }
  }

  /** Catches up with the page when it changes slide by itself. */
  function syncSlide(): void {
    if (!deck || !picking) return;
    if (!deck.slides[0]?.isConnected) {
      // Hot reloading replaced the whole deck.
      const found = froedeDeck.find((r) => ({
        left: (r.left - frame.x) / frame.scale,
        top: (r.top - frame.y) / frame.scale,
        width: r.width / frame.scale,
        height: r.height / frame.scale,
      }));
      const slide = activeSlide;
      closeDeck();
      if (found) openDeck({ slide });
      return;
    }
    const now = froedeDeck.activeIndex(deck);
    if (now === -1 || now === activeSlide) return;
    activeSlide = now;
    strip?.mark(now);
    remember();
    if (deck.kind === "single") deselect();
  }

  /** Goes to a slide. Always true, so a key handler can return it as "done". */
  function goToSlide(index: number, focusList = false): true {
    if (!deck) return true;
    wantedSlide = Math.max(0, Math.min(index, deck.slides.length - 1));
    if (travelling) return true; // the trip under way picks up the new stop
    travelling = true;
    void (async () => {
      await flushNudge();
      deselect();
      let arrived = true;
      let tried: number | null = null;
      while (deck && wantedSlide !== null && wantedSlide !== tried) {
        tried = wantedSlide;
        arrived = await froedeDeck.goTo(deck, tried, (event, on) => {
          pressing = true;
          try {
            on.dispatchEvent(event);
          } finally {
            pressing = false;
          }
        });
      }
      wantedSlide = null;
      travelling = false;
      // Going past a video or a recording must not start it.
      for (const media of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
        if (!media.paused) media.pause();
      }
      if (!arrived) froedeUi.toast(t("froede: this deck would not go to that slide"), "bad");
      syncSlide();
      if (focusList) strip?.focusRow(activeSlide);
    })();
    return true;
  }

  let operating = false;

  async function slideOp(op: FroedeSlideOp["op"], index: number, to?: number): Promise<void> {
    const slide = deck?.slides[index];
    const containerPath = deck && domPath(deck.container);
    if (!deck || !slide || !containerPath || operating) return;
    if (op === "delete" && deck.slides.length < 2) {
      froedeUi.toast(t("froede: a deck needs at least one slide"), "bad");
      return;
    }
    operating = true;
    await flushNudge();
    const siblings = [...deck.container.children];
    const { on } = deck.marker;
    const response = await send<FroedeWriteResponse>({
      kind: "froede-slide-op",
      slide: {
        op,
        urlPath: location.pathname,
        containerPath,
        slides: deck.slides.map((s) => siblings.indexOf(s)),
        index,
        to,
        activeClass: on && /^[\w-]{1,100}$/.test(on) ? on : undefined,
        expect: { tag: slide.localName, id: slide.id, heading: froedeDeck.headingOf(slide) },
      },
    });
    operating = false;
    if (!response.ok) {
      froedeUi.toast(`froede: ${t(response.error ?? "")}`, "bad");
      return;
    }
    const last = deck.slides.length - 1;
    const landing = { move: to ?? index, duplicate: index + 1, delete: Math.min(index, last - 1) }[op];
    const what = {
      move: `slide ${index + 1} is now slide ${(to ?? index) + 1}`,
      duplicate: `slide ${index + 1} duplicated`,
      delete: `slide ${index + 1} deleted, Ctrl+Z brings it back`,
    }[op];
    const { text, warn } = savedWhere(response);
    // The page's own script counted its slides when it loaded, so a deck with
    // another order or another length only works after loading again.
    reloadKeeping({
      slide: landing,
      focusList: true,
      message: `froede: ${what}${warn ? `. It was ${text}` : ""}`,
      warn,
    });
  }

  /** Whether slides are drawn at a fixed size and scaled to the window. */
  function fixedStage(): boolean {
    const slide = deck?.kind === "single" ? deck.slides[activeSlide] : undefined;
    if (!slide?.offsetWidth) return false;
    const drawn = slide.getBoundingClientRect().width / frame.scale;
    return Math.abs(drawn / slide.offsetWidth - 1) > 0.005;
  }
})();
