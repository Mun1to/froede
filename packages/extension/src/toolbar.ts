/// <reference path="./types.d.ts" />
// The small bar that floats next to the selected element, like the ones in
// Notion or Canva: what is used nine times out of ten, one row, only the
// buttons that make sense for that element. Everything else lives in the full
// panel behind its "..." button. It only draws and reports what was pressed;
// content.ts decides what each press does to the page and the file.
const froedeToolbar = (() => {
  interface ColorSpec {
    /** "#rrggbb" of what the page shows now. */
    value: string;
    /** True when there is no colour at all (transparent). */
    none: boolean;
    live(value: string): void;
    commit(value: string): void;
  }
  interface Spec {
    /** Font size in px. `final` is false while the number is still being changed. */
    /** The piece being edited: the bar looks around it for the side that hides the least. */
    piece: Element;
    size?: { value: number; set(px: number, final: boolean): void };
    bold?: { on: boolean; toggle(): void };
    text?: ColorSpec;
    fill?: ColorSpec;
    align?: { value: "left" | "center" | "right"; set(value: "left" | "center" | "right"): void };
    link?: { value: string; set(value: string): void };
    image?: { value: string; set(value: string): void };
    /** Pressing here starts dragging the piece, even while its text is open. */
    grip?: (event: MouseEvent) => void;
    duplicate?: () => void;
    remove: () => void;
    more?: { open: boolean; toggle(): void };
  }
  interface Bounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }
  interface Placed {
    /** Which side of the element the bar ended up on. */
    side: "above" | "below" | "inside";
    left: number;
    right: number;
    top: number;
    bottom: number;
  }

  const t = froedeI18n.t;
  /** When something was last saved, so a bar rebuilt a moment later still says so. */
  let savedAt = 0;
  /** What "Saved" takes when it shows (its width and its margin in ui.ts). */
  const SAVED_ROOM = 94;
  let live: { show(): void; el: HTMLElement } | null = null;
  const SAVED_FOR = 2600;

  function sep(): HTMLElement {
    const el = document.createElement("span");
    el.className = "sep";
    return el;
  }

  function color(label: string, icon: "textColor" | "fill", spec: ColorSpec): HTMLElement {
    const wrap = document.createElement("label");
    wrap.className = "icon swatch";
    wrap.title = label;
    wrap.innerHTML = froedeUi.icon(icon);
    wrap.style.setProperty("--c", spec.none ? "currentColor" : spec.value);
    const input = document.createElement("input");
    input.type = "color";
    input.value = spec.value;
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => {
      wrap.style.setProperty("--c", input.value);
      spec.live(input.value);
    });
    input.addEventListener("change", () => spec.commit(input.value));
    wrap.append(input);
    return wrap;
  }

  /** The spot taken for a piece, kept while it is selected so the bar does not jump as it changes. */
  let taken: { piece: Element; side: "above" | "below"; shift: number } | null = null;

  /** How much of the rest of the page a bar placed here would hide, in square pixels. */
  function hides(piece: Element, left: number, top: number, width: number, height: number): number {
    const found = new Set<Element>();
    for (const fy of [0.1, 0.5, 0.9]) {
      for (let i = 0; i <= 8; i++) {
        const at = document.elementsFromPoint(left + 2 + ((width - 4) * i) / 8, top + height * fy);
        const el = at.find((e) => !e.closest("#froede-ui"));
        if (el && !el.contains(piece) && !piece.contains(el)) found.add(el);
      }
    }
    let area = 0;
    for (const el of found) {
      const style = getComputedStyle(el);
      const solid = /^(IMG|VIDEO|CANVAS|INPUT|BUTTON|svg)$/.test(el.tagName) || style.backgroundColor !== "rgba(0, 0, 0, 0)";
      let rects: Iterable<DOMRect> = [el.getBoundingClientRect()];
      if (!solid) {
        // A title is as wide as the page: only its letters count, not the blank beside them.
        const range = document.createRange();
        range.selectNodeContents(el);
        rects = range.getClientRects();
      }
      for (const r of rects) {
        const w = Math.min(r.right, left + width) - Math.max(r.left, left);
        const h = Math.min(r.bottom, top + height) - Math.max(r.top, top);
        if (w > 0 && h > 0) area += w * h;
      }
    }
    return area;
  }

  function create(spec: Spec): {
    el: HTMLElement;
    place(r: DOMRect, bounds: Bounds, hidden: boolean): Placed;
    saved(): void;
  } {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", t("Edit this piece"));

    const groups: HTMLElement[][] = [];
    const group = (...items: HTMLElement[]): void => {
      if (items.length) groups.push(items);
    };

    if (spec.grip) {
      const grip = froedeUi.button(t("Move: drag me"), "move", () => {});
      grip.classList.add("grip");
      froedeUi.on(grip, "mousedown", spec.grip);
      group(grip);
    }

    if (spec.size) {
      const size = spec.size;
      let value = size.value;
      let timer = 0;
      const box = document.createElement("div");
      box.className = "size";
      const input = document.createElement("input");
      input.type = "number";
      input.min = "1";
      input.max = "999";
      input.name = "size";
      input.value = String(value);
      input.setAttribute("aria-label", t("Font size"));
      const step = (by: number): void => {
        value = Math.max(1, Math.min(999, Math.round(value) + by));
        input.value = String(value);
        size.set(value, false);
        clearTimeout(timer);
        timer = window.setTimeout(() => size.set(value, true), 500);
      };
      input.addEventListener("change", () => {
        const n = Math.round(Number(input.value));
        if (input.value === "" || !Number.isFinite(n) || n < 1 || n > 999) {
          input.value = String(value);
          return;
        }
        value = n;
        size.set(n, true);
      });
      box.append(
        froedeUi.button(t("Smaller"), "minus", () => step(-1)),
        input,
        froedeUi.button(t("Bigger"), "plus", () => step(1)),
      );
      group(box);
    }

    const style: HTMLElement[] = [];
    if (spec.bold) {
      const b = froedeUi.button(t("Bold"), "bold", () => spec.bold!.toggle());
      b.classList.toggle("on", spec.bold.on);
      style.push(b);
    }
    if (spec.text) style.push(color(t("Text color"), "textColor", spec.text));
    if (spec.fill) style.push(color(t("Background color"), "fill", spec.fill));
    if (spec.align) {
      const order = ["left", "center", "right"] as const;
      const names = { left: "alignLeft", center: "alignCenter", right: "alignRight" } as const;
      const next = order[(order.indexOf(spec.align.value) + 1) % order.length]!;
      style.push(
        froedeUi.button(t("Align text: {to}", { to: t(next) }), names[spec.align.value], () =>
          spec.align!.set(next),
        ),
      );
    }
    group(...style);

    const webField = (
      icon: "link" | "image",
      label: string,
      placeholder: string,
      field: { value: string; set(value: string): void },
    ): HTMLElement => {
      const open = froedeUi.button(label, icon, () => {
        const row = document.createElement("div");
        row.className = "web";
        const input = document.createElement("input");
        input.type = "text";
        input.name = icon;
        input.value = field.value;
        input.placeholder = placeholder;
        input.setAttribute("aria-label", label);
        const done = (apply: boolean): void => {
          if (apply && input.value !== field.value) field.set(input.value.trim());
          else fill();
        };
        // Keys never reach a field here (the guard in content.ts keeps them
        // from the page and handles Enter and Esc by leaving the field), so
        // leaving it, one way or another, is what applies the change.
        input.addEventListener("change", () => done(true));
        row.append(
          input,
          froedeUi.button(t("Apply"), "check", () => done(true)),
          froedeUi.button(t("Cancel"), "close", () => done(false)),
        );
        bar.replaceChildren(row);
        input.focus();
        input.select();
      });
      return open;
    };
    const extra: HTMLElement[] = [];
    if (spec.link) extra.push(webField("link", t("Link address"), "https://", spec.link));
    if (spec.image) extra.push(webField("image", t("Change image"), "images/photo.jpg", spec.image));
    group(...extra);

    const end: HTMLElement[] = [];
    if (spec.duplicate) end.push(froedeUi.button(t("Duplicate (Ctrl+D)"), "copy", spec.duplicate));
    end.push(froedeUi.button(t("Delete (Delete)"), "trash", spec.remove));
    if (spec.more) {
      const more = froedeUi.button(t("More options"), "more", () => spec.more!.toggle());
      more.classList.toggle("on", spec.more.open);
      end.push(more);
    }
    group(...end);

    const savedEl = document.createElement("span");
    savedEl.className = "saved";
    savedEl.setAttribute("aria-live", "polite");
    savedEl.innerHTML = `${froedeUi.icon("check")}<span></span>`;
    savedEl.lastElementChild!.textContent = t("Saved");

    function fill(): void {
      const items: HTMLElement[] = [];
      groups.forEach((g, i) => {
        if (i > 0) items.push(sep());
        items.push(...g);
      });
      // Each button says its name at once, away from the piece, instead of the
      // browser's own slow hint on top of it.
      for (const item of items) {
        if (!item.title) continue;
        item.dataset.tip = item.title;
        item.removeAttribute("title");
      }
      bar.replaceChildren(...items, savedEl);
    }
    fill();

    let hideTimer = 0;
    const show = (): void => {
      savedEl.classList.add("show");
      clearTimeout(hideTimer);
      hideTimer = window.setTimeout(
        () => savedEl.classList.remove("show"),
        Math.max(200, SAVED_FOR - (Date.now() - savedAt)),
      );
    };
    if (Date.now() - savedAt < SAVED_FOR) show();
    const me = { show, el: bar };
    live = me;

    return {
      el: bar,
      saved(): void {
        savedAt = Date.now();
        show();
      },
      place(r, bounds, hidden): Placed {
        bar.style.visibility = hidden ? "hidden" : "visible";
        // "Saved" opens and closes inside the bar: its room is always counted, so the bar never has to move for it.
        const width = bar.offsetWidth - savedEl.offsetWidth + SAVED_ROOM;
        const height = bar.offsetHeight;
        // Room for the corner handles, which sit just outside the element.
        const gap = 14;
        const clamp = (x: number): number => Math.max(bounds.left, Math.min(x, bounds.right - width));
        let left = clamp(r.left);
        const above = r.top - height - gap;
        const below = r.bottom + gap;
        let top: number;
        let side: Placed["side"];
        const fits = { above: above >= bounds.top, below: below + height <= bounds.bottom };
        if (fits.above || fits.below) {
          const kept = taken?.piece === spec.piece && fits[taken.side] ? taken : null;
          if (kept) {
            side = kept.side;
            left = clamp(r.left + kept.shift);
          } else {
            // Over the start of the piece if that hides nothing; if not, under it, and
            // if not, sliding along it until the neighbours are clear.
            const sides = (["above", "below"] as const).filter((s) => fits[s]);
            const spare = r.width - width;
            const shifts = spare > 0 ? [0.25, 0.5, 0.75, 1].map((part) => Math.max(spare, r.width / 2) * part) : [spare];
            let best = { side: sides[0]!, left, hidden: Infinity };
            search: for (const shift of [0, ...shifts]) {
              for (const s of sides) {
                const x = clamp(r.left + shift);
                const covered = hides(spec.piece, x, s === "above" ? above : below, width, height);
                // Further away only when it is clearly better.
                if (covered < best.hidden * 0.5) best = { side: s, left: x, hidden: covered };
                if (best.hidden === 0) break search;
              }
            }
            side = best.side;
            left = best.left;
          }
          if (!hidden) taken = { piece: spec.piece, side, shift: left - clamp(r.left) };
          top = side === "above" ? above : below;
        } else {
          // The piece fills the window: the bar has to sit on it.
          top = Math.max(bounds.top, Math.min(r.top + 8, bounds.bottom - height));
          side = "inside";
        }
        bar.classList.toggle("under", side !== "above");
        bar.style.left = `${Math.round(left)}px`;
        bar.style.top = `${Math.round(top)}px`;
        return { side, left, right: left + width, top, bottom: top + height };
      },
    };
  }

  /** Says "Saved" in the bar that is on screen, if there is one. */
  function saved(): boolean {
    savedAt = Date.now();
    if (!live?.el.isConnected) return false;
    live.show();
    return true;
  }

  function forget(): void {
    live = null;
    taken = null;
  }

  /** The piece was let go: next time, the bar looks for its spot again. */
  function letGo(): void {
    taken = null;
  }

  return { create, saved, forget, letGo };
})();
