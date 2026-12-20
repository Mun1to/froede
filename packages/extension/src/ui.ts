/// <reference path="./types.d.ts" />
// Everything froede draws on top of a page lives in one shadow root, so the
// page's CSS cannot restyle it and the page's scripts never see its events.
const froedeUi = (() => {
  type UiEventType = "click" | "mousedown";
  type Handler = (event: MouseEvent) => void;

  const handlers: Record<UiEventType, WeakMap<EventTarget, Handler>> = {
    click: new WeakMap(),
    mousedown: new WeakMap(),
  };
  let host: HTMLElement | null = null;
  let shadow: ShadowRoot | null = null;
  let toastEl: HTMLElement | null = null;
  let toastTimer = 0;
  let closeDialog: (() => void) | null = null;

  const ICONS = {
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    hide: '<path d="m14 6-6 6 6 6"/>',
    show: '<path d="m10 6 6 6-6 6"/>',
    parent: '<rect x="9" y="9" width="6" height="6" rx="1"/><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/>',
    minus: '<path d="M6 12h12"/>',
    plus: '<path d="M12 6v12M6 12h12"/>',
    bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
    textColor: '<path d="m6 15 6-11 6 11M8.5 10.5h7"/><path d="M5 20h14" style="stroke:var(--c,currentColor);stroke-width:3.5"/>',
    fill: '<path d="M12 3s6 6 6 10a6 6 0 0 1-12 0c0-4 6-10 6-10z"/><path d="M5 21h14" style="stroke:var(--c,currentColor);stroke-width:2.5"/>',
    alignLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
    alignCenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
    alignRight: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-9 9"/>',
    more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    move: '<path d="M12 3v18M3 12h18M12 3 9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/>',
  } as const;

  function icon(name: keyof typeof ICONS): string {
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  }

  const CSS = `
    :host {
      all: initial;
      --bg: #ffffff; --field: #f1f1f8; --hover: #e6e6f3; --line: #d3d3e4;
      --ink: #14142b; --soft: #4b4b6b; --brand: #4a37e6; --ok: #0b7a4b; --warn: #8a5a00; --bad: #c01d3c;
      --shadow: 0 6px 22px rgba(20,20,43,.2);
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
      color: var(--ink);
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --bg: #1a1a38; --field: #26264f; --hover: #34346b; --line: #41417d;
        --ink: #f0f0ff; --soft: #cfcff0; --brand: #8b7dff; --ok: #4fd8a0; --warn: #f5c451; --bad: #ff8095;
        --shadow: 0 8px 26px rgba(0,0,0,.5);
      }
    }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
    button:focus-visible, input:focus-visible, li:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
    .icon { width: 28px; height: 28px; border-radius: 7px; display: grid; place-items: center; color: var(--soft); flex: none; position: relative; }
    .icon:hover { background: var(--hover); color: var(--ink); }
    .icon.grip { cursor: grab; }
    .icon.on { background: var(--hover); color: var(--brand); }
    .icon:disabled { opacity: .35; cursor: default; background: none; }

    .bar {
      position: fixed; z-index: 2147483646; display: flex; align-items: center; flex-wrap: wrap; gap: 2px;
      padding: 3px; border-radius: 10px; background: var(--bg); border: 1px solid var(--line);
      box-shadow: var(--shadow); max-width: calc(100vw - 16px); width: max-content;
    }
    .bar .icon { width: 32px; height: 32px; }
    .bar .icon svg { width: 18px; height: 18px; }
    .bar [data-tip]:hover::after {
      content: attr(data-tip); position: absolute; left: 50%; bottom: calc(100% + 9px); transform: translateX(-50%); padding: 5px 9px; border-radius: 7px;
      background: var(--ink); color: var(--bg); font-size: 13px; line-height: 1.3; white-space: nowrap; pointer-events: none;
    }
    .bar.under [data-tip]:hover::after { bottom: auto; top: calc(100% + 9px); }
    .bar [data-tip]:first-child:hover::after { left: 0; transform: none; }
    .bar .sep { width: 1px; height: 18px; background: var(--line); margin: 0 3px; flex: none; }
    .bar .size { display: flex; align-items: center; gap: 0; }
    .bar .size input { width: 38px; height: 28px; padding: 0; text-align: center; border-color: transparent; background: transparent; }
    .bar .size input:hover, .bar .size input:focus { border-color: var(--line); background: var(--field); }
    .bar .swatch input[type="color"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; border: 0; cursor: pointer; }
    .bar .swatch { --c: currentColor; }
    .bar .swatch svg path:last-child { filter: drop-shadow(0 0 .7px rgba(255,255,255,.85)); }
    .bar .web { display: flex; align-items: center; gap: 4px; padding: 0 2px; }
    .bar .web input { width: 230px; }
    .bar .saved { display: inline-flex; align-items: center; gap: 3px; width: 0; margin-left: -2px; overflow: hidden; white-space: nowrap; color: var(--ok); font-size: 14px; opacity: 0; flex: none; transition: width .16s ease, opacity .16s ease; }
    .bar .saved.show { width: 88px; margin-left: 4px; opacity: 1; }
    .pill {
      position: fixed; left: calc((100% + var(--left, 0px) - var(--right, 0px)) / 2); bottom: 66px; transform: translateX(-50%); z-index: 2147483647;
      display: flex; align-items: center; gap: 4px; padding: 4px 10px 4px 8px; border-radius: 999px; background: var(--bg); color: var(--ok);
      border: 1px solid var(--line); box-shadow: var(--shadow); pointer-events: none;
    }

    .toast {
      position: fixed; left: calc((100% + var(--left, 0px) - var(--right, 0px)) / 2); bottom: 18px; transform: translateX(-50%); z-index: 2147483647;
      max-width: min(620px, calc(100vw - var(--left, 0px) - var(--right, 0px) - 24px)); width: max-content; padding: 10px 16px; border-radius: 10px;
      background: var(--bg); font-size: 15px; box-shadow: var(--shadow); border: 1px solid var(--line); pointer-events: none;
      text-wrap: pretty;
    }
    .toast.warn { color: var(--warn); }
    .toast.bad { color: var(--bad); }

    .handle {
      position: fixed; width: 10px; height: 10px; z-index: 2147483645;
      background: #fff; border: 1.5px solid #5b4bff; border-radius: 50%;
      box-shadow: 0 0 0 1px rgba(0,0,0,.12); cursor: nwse-resize;
    }
    .handle.ne, .handle.sw { cursor: nesw-resize; }
    .guide { position: fixed; z-index: 2147483644; background: #e5006e; pointer-events: none; display: none; }
    .guide.v { width: 1px; }
    .guide.h { height: 1px; }
    .badge {
      position: fixed; left: 16px; bottom: 16px; z-index: 2147483645; display: flex; align-items: center; gap: 2px;
      padding: 4px; border-radius: 10px; background: var(--bg); border: 1px solid var(--line); box-shadow: var(--shadow);
    }

    .confirm { position: fixed; inset: 0; z-index: 2147483647; background: rgba(15,12,41,.6); display: grid; place-items: center; }
    .confirm > div { max-width: 420px; padding: 20px 22px; border-radius: 14px; background: var(--bg); font-size: 14px; box-shadow: var(--shadow); border: 1px solid var(--line); }
    .confirm p { margin: 0 0 16px; }
    .confirm .actions { display: flex; gap: 8px; justify-content: flex-end; }
    .confirm button { padding: 8px 14px; border-radius: 8px; background: var(--field); }
    .confirm button:hover { background: var(--hover); }
    .confirm button.main { background: var(--brand); color: #fff; }
    @media (prefers-color-scheme: dark) { .confirm button.main { color: #14142b; } }

    .panel {
      position: fixed; z-index: 2147483646; width: 256px; padding: 14px; border-radius: 14px;
      background: var(--bg); border: 1px solid var(--line); box-shadow: var(--shadow);
    }
    .panel.docked { top: 0; right: 0; bottom: 0; width: 264px; border-radius: 0; overflow-y: auto; box-shadow: none; border-left: 1px solid var(--line); padding: 14px 16px; }
    .panel header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; min-height: 28px; }
    .panel header b { font-size: 15px; }
    .panel section + section { margin-top: 14px; }
    .panel h4 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--soft); }
    .row { display: flex; align-items: center; gap: 10px; }
    .row + .row { margin-top: 8px; }
    .field { flex: 1; display: flex; align-items: center; gap: 8px; min-width: 0; }
    .field span { color: var(--ink); flex: none; min-width: 34px; }
    .field.wide span { min-width: 76px; }
    input[type="number"], input[type="text"] {
      width: 100%; min-width: 0; height: 30px; padding: 0 8px; font: inherit; color: var(--ink);
      background: var(--field); border: 1px solid var(--line); border-radius: 7px; appearance: textfield;
    }
    input[type="number"]::-webkit-inner-spin-button { display: none; }
    input[type="color"] {
      appearance: none; width: 30px; height: 30px; padding: 0; flex: none; border-radius: 50%;
      border: 2px solid var(--line); cursor: pointer; background: none; overflow: hidden;
    }
    input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
    input[type="color"]::-webkit-color-swatch { border: 0; border-radius: 50%; }
    input[type="color"].none::-webkit-color-swatch { background: linear-gradient(135deg, var(--bg) 46%, #e5006e 46% 54%, var(--bg) 54%) !important; }
    input[type="checkbox"] { width: 18px; height: 18px; margin: 0; accent-color: var(--brand); cursor: pointer; flex: none; }
    .panel .tips { margin: 18px 0 0; padding: 0; list-style: none; color: var(--soft); display: grid; gap: 8px; text-wrap: pretty; }
    .panel .tips b { color: var(--ink); font-weight: 600; }

    .strip {
      position: fixed; z-index: 2147483646; left: 0; top: 0; bottom: 0; width: 232px;
      display: flex; flex-direction: column; background: var(--bg); border-right: 1px solid var(--line);
    }
    .strip header { display: flex; align-items: center; gap: 2px; padding: 12px 10px 8px 16px; }
    .strip header b { font-size: 15px; }
    .strip header span { margin-left: 8px; color: var(--soft); flex: 1; font-variant-numeric: tabular-nums; }
    .strip ol { flex: 1; margin: 0; padding: 4px 12px 16px 10px; list-style: none; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--line) transparent; position: relative; }
    .strip li { display: grid; grid-template-columns: 28px 1fr; gap: 8px; padding: 6px 0; cursor: pointer; border-radius: 8px; user-select: none; }
    .strip li:focus-visible { outline: none; }
    .strip li:focus-visible .thumb { outline: 3px solid var(--brand); }
    .strip li { scroll-margin: 10px; }
    .strip li .side { display: flex; flex-direction: column; align-items: center; gap: 0; padding-top: 1px; color: var(--soft); font-variant-numeric: tabular-nums; }
    .strip li .icon { width: 26px; height: 26px; visibility: hidden; }
    .strip li:hover .icon, .strip li:focus-within .icon, .strip li.on .icon { visibility: visible; }
    .strip li.on .side { color: var(--ink); font-weight: 700; }
    .thumb { width: 172px; border-radius: 6px; overflow: hidden; background: var(--field); position: relative; outline: 1px solid var(--line); contain: strict; }
    .strip li:hover .thumb { outline-color: var(--soft); }
    .strip li.on .thumb { outline: 3px solid var(--brand); }
    .strip li.lifted { opacity: .35; }
    .strip .drop { position: absolute; left: 46px; right: 12px; height: 4px; border-radius: 2px; background: var(--brand); pointer-events: none; display: none; }
    .strip footer { padding: 12px 16px 14px; border-top: 1px solid var(--line); color: var(--ink); text-wrap: pretty; }
    .strip footer b { color: var(--warn); font-weight: 600; }
    .strip footer p { margin: 0; }
    .strip footer b.plain { color: var(--ink); }
    .strip footer .command { display: flex; align-items: center; gap: 4px; margin-top: 4px; }
    .strip footer code { flex: 1; min-width: 0; font: 12px/1.5 ui-monospace, Consolas, monospace; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .strip footer p + p { margin-top: 6px; color: var(--soft); }
    .reopen { position: fixed; z-index: 2147483646; left: 0; top: 12px; height: 36px; padding: 0 12px 0 8px; display: flex; align-items: center; gap: 4px; background: var(--bg); border-radius: 0 10px 10px 0; font-weight: 600; }
    .reopen:hover { background: var(--hover); }
  `;

  function root(): ShadowRoot {
    if (host?.isConnected && shadow) return shadow;
    host = document.createElement("div");
    host.id = "froede-ui";
    host.setAttribute("data-froede-ui", "");
    shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = CSS;
    shadow.append(style);
    document.documentElement.append(host);
    return shadow;
  }

  function add(el: HTMLElement): void {
    root().append(el);
  }

  /** Registers a handler the guard in content.ts will call; see dispatch(). */
  function on(el: EventTarget, type: UiEventType, handler: Handler): void {
    handlers[type].set(el, handler);
  }

  function owns(event: Event): boolean {
    return host !== null && event.composedPath().includes(host);
  }

  /** The element inside froede's own UI an event really came from. */
  function innerTarget(event: Event): Element | null {
    const first = event.composedPath()[0];
    return first instanceof Element ? first : null;
  }

  /**
   * Runs froede's own handlers for an event that is about to be stopped. The
   * guard catches events before the page does, which also means before they
   * would reach our elements, so ours are looked up instead of listened for.
   */
  function dispatch(event: MouseEvent, type: UiEventType): void {
    for (const node of event.composedPath()) {
      if (node === host) return;
      const handler = handlers[type].get(node);
      if (!handler) continue;
      if (node instanceof HTMLButtonElement && node.disabled) return;
      handler(event);
      return;
    }
  }

  function toast(text: string, kind: "info" | "warn" | "bad" = "info", ms?: number): void {
    if (!toastEl?.isConnected) {
      toastEl = document.createElement("div");
      toastEl.setAttribute("role", "status");
      add(toastEl);
    }
    // What has to be read never shares its place with the small "Saved".
    pillEl?.remove();
    toastEl.className = `toast ${kind}`;
    toastEl.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl?.remove(), ms ?? (kind === "info" ? 2600 : 6000));
  }

  let pillEl: HTMLElement | null = null;
  let pillTimer = 0;

  /**
   * A small "Saved" for when there is no toolbar to say it in (after a delete,
   * say). Errors and warnings are the only things that get the big toast.
   */
  function pill(text: string): void {
    if (!pillEl?.isConnected) {
      pillEl = document.createElement("div");
      pillEl.className = "pill";
      pillEl.setAttribute("role", "status");
      add(pillEl);
    }
    pillEl.innerHTML = `${icon("check")}<span></span>`;
    pillEl.lastElementChild!.textContent = text;
    clearTimeout(pillTimer);
    pillTimer = window.setTimeout(() => pillEl?.remove(), 1500);
  }

  /** The part of the window left between two columns, where messages go. */
  function setStage(left: number, right: number): void {
    root();
    host!.style.setProperty("--left", `${left}px`);
    host!.style.setProperty("--right", `${right}px`);
  }

  function button(label: string, iconName: keyof typeof ICONS, action: () => void): HTMLButtonElement {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "icon";
    el.title = label;
    el.setAttribute("aria-label", label);
    el.innerHTML = icon(iconName);
    on(el, "click", action);
    return el;
  }

  /** Asks a question over the page. Resolves with the chosen value, or null. */
  function ask<T extends string>(
    question: string,
    choices: Array<{ value: T; label: string; main?: boolean }>,
  ): Promise<T | null> {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "confirm";
      const box = document.createElement("div");
      box.setAttribute("role", "alertdialog");
      const text = document.createElement("p");
      text.textContent = question;
      const actions = document.createElement("div");
      actions.className = "actions";
      const done = (value: T | null): void => {
        wrap.remove();
        closeDialog = null;
        resolve(value);
      };
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = froedeI18n.t("Cancel");
      on(cancel, "click", () => done(null));
      actions.append(cancel);
      let first: HTMLButtonElement = cancel;
      for (const choice of choices) {
        const el = document.createElement("button");
        el.type = "button";
        el.textContent = choice.label;
        if (choice.main) {
          el.className = "main";
          first = el;
        }
        on(el, "click", () => done(choice.value));
        actions.append(el);
      }
      box.append(text, actions);
      wrap.append(box);
      on(wrap, "click", (event) => {
        if (innerTarget(event) === wrap) done(null);
      });
      closeDialog = () => done(null);
      add(wrap);
      first.focus();
    });
  }

  return {
    add,
    on,
    owns,
    innerTarget,
    dispatch,
    toast,
    pill,
    setStage,
    button,
    icon,
    ask,
    dialogOpen: (): boolean => closeDialog !== null,
    closeDialog: (): void => closeDialog?.(),
  };
})();
