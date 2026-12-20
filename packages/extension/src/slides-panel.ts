/// <reference path="./types.d.ts" />
// The strip of slides on the left: every slide in miniature, click to go to
// it, drag to reorder, and duplicate or delete from the row itself.
const froedeSlides = (() => {
  interface Actions {
    goTo(index: number): void;
    move(index: number, to: number): void;
    duplicate(index: number): void;
    remove(index: number): void;
    undo(): void;
    redo(): void;
    hide(hidden: boolean): void;
    /** Hands the mouse over until it is released. */
    drag(onMove: (e: MouseEvent) => void, onUp: (e: MouseEvent) => void): void;
  }

  interface PageNote {
    generatedBy: string;
    sourceReachable: boolean;
    /** Where to start froede, and with which --site, to reach the script. */
    startIn?: string;
    site?: string;
  }

  const WIDTH = 232;
  const THUMB = 172;
  const DRAG_DISTANCE = 5;

  function create(deck: FroedeDeck, actions: Actions, reorderable: boolean) {
    const strip = document.createElement("aside");
    strip.className = "strip";
    strip.setAttribute("aria-label", froedeI18n.t("Slides"));
    const header = document.createElement("header");
    const name = document.createElement("b");
    name.textContent = froedeI18n.t("Slides");
    const count = document.createElement("span");
    const undo = froedeUi.button(froedeI18n.t("Undo (Ctrl+Z)"), "undo", actions.undo);
    const redo = froedeUi.button(froedeI18n.t("Redo (Ctrl+Shift+Z)"), "redo", actions.redo);
    undo.disabled = true;
    redo.disabled = true;
    const hide = froedeUi.button(froedeI18n.t("Hide the slides"), "hide", () => actions.hide(true));
    header.append(name, count, undo, redo, hide);
    const list = document.createElement("ol");
    const drop = document.createElement("div");
    drop.className = "drop";
    const footer = document.createElement("footer");
    footer.hidden = true;
    strip.append(header, list, footer);

    const reopen = document.createElement("button");
    reopen.type = "button";
    reopen.className = "reopen";
    reopen.innerHTML = `${froedeUi.icon("show")}${froedeI18n.t("Slides")}`;
    froedeUi.on(reopen, "click", () => actions.hide(false));

    let rows: HTMLLIElement[] = [];
    let active = -1;
    let watcher: IntersectionObserver | null = null;

    function drawRow(index: number): void {
      const thumb = rows[index]?.querySelector<HTMLElement>(".thumb");
      if (!thumb) return;
      try {
        froedeDeck.draw(deck, index, thumb, THUMB);
      } catch {
        thumb.style.height = `${Math.round((THUMB * 9) / 16)}px`;
      }
    }

    /** Rows waiting for their miniature. Drawn one by one, between frames. */
    const waiting = new Set<HTMLLIElement>();
    let drawing = 0;

    function drawNext(deadline: IdleDeadline): void {
      drawing = 0;
      for (const row of waiting) {
        waiting.delete(row);
        drawRow(rows.indexOf(row));
        if (deadline.timeRemaining() < 12) break;
      }
      if (waiting.size > 0) drawing = requestIdleCallback(drawNext, { timeout: 250 });
    }

    function build(): void {
      count.textContent = String(deck.slides.length);
      watcher?.disconnect();
      waiting.clear();
      // Only the miniatures in sight are drawn: a long deck is hundreds of
      // elements per slide, and most of them are never scrolled to.
      watcher = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            watcher?.unobserve(entry.target);
            waiting.add(entry.target as HTMLLIElement);
          }
          if (waiting.size > 0 && !drawing) drawing = requestIdleCallback(drawNext, { timeout: 250 });
        },
        { root: list, rootMargin: "300px 0px" },
      );
      rows = deck.slides.map((slide, i) => {
        const row = document.createElement("li");
        row.tabIndex = 0;
        row.setAttribute("aria-label", froedeI18n.t("Slide {n}: {title}", { n: i + 1, title: froedeDeck.titleOf(slide) }));
        const side = document.createElement("div");
        side.className = "side";
        const number = document.createElement("span");
        number.textContent = String(i + 1);
        side.append(number);
        if (reorderable) {
          const copy = froedeUi.button(froedeI18n.t("Duplicate (Ctrl+D)"), "copy", () => actions.duplicate(i));
          const trash = froedeUi.button(froedeI18n.t("Delete (Del)"), "trash", () => actions.remove(i));
          trash.disabled = deck.slides.length < 2;
          side.append(copy, trash);
        }
        const thumb = document.createElement("div");
        thumb.className = "thumb";
        thumb.style.height = `${Math.round((THUMB * 9) / 16)}px`;
        row.append(side, thumb);
        froedeUi.on(row, "mousedown", (event) => press(event, i));
        return row;
      });
      list.replaceChildren(...rows, drop);
      rows.forEach((row) => watcher?.observe(row));
      mark(active);
    }

    /** A press on a row: a click goes to the slide, a drag carries it. */
    function press(event: MouseEvent, from: number): void {
      if (event.button !== 0) return;
      event.preventDefault();
      rows[from]?.focus({ preventScroll: true });
      const startY = event.clientY;
      let target = from;
      let lifted = false;
      let scroller = 0;
      let pointerY = startY;

      const place = (): void => {
        const boxes = rows.map((r) => r.getBoundingClientRect());
        let gap = boxes.findIndex((b) => pointerY < b.top + b.height / 2);
        if (gap === -1) gap = rows.length;
        target = gap > from ? gap - 1 : gap;
        const edge = gap < rows.length ? boxes[gap]!.top : boxes[rows.length - 1]!.bottom;
        drop.style.top = `${edge - list.getBoundingClientRect().top + list.scrollTop - 2}px`;
        drop.style.display = target === from ? "none" : "block";
      };
      const roll = (): void => {
        const box = list.getBoundingClientRect();
        const pull = pointerY < box.top + 40 ? -10 : pointerY > box.bottom - 40 ? 10 : 0;
        if (pull) {
          list.scrollTop += pull;
          place();
        }
        scroller = requestAnimationFrame(roll);
      };

      actions.drag(
        (e) => {
          pointerY = e.clientY;
          if (!lifted && (!reorderable || Math.abs(pointerY - startY) < DRAG_DISTANCE)) return;
          if (!lifted) {
            lifted = true;
            rows[from]?.classList.add("lifted");
            scroller = requestAnimationFrame(roll);
          }
          place();
        },
        () => {
          cancelAnimationFrame(scroller);
          drop.style.display = "none";
          rows[from]?.classList.remove("lifted");
          if (!lifted) actions.goTo(from);
          else if (target !== from) actions.move(from, target);
        },
      );
    }

    function mark(index: number): void {
      if (rows[index] && index !== active) {
        rows[index]!.scrollIntoView({ block: "nearest" });
      }
      active = index;
      rows.forEach((row, i) => {
        row.classList.toggle("on", i === index);
        if (i === index) row.setAttribute("aria-current", "true");
        else row.removeAttribute("aria-current");
      });
    }

    return {
      width: WIDTH,
      element: strip,
      mark,
      redraw: drawRow,
      rebuild: build,
      focusRow: (index: number): void => rows[index]?.focus({ preventScroll: true }),
      holdsFocus: (event: Event): boolean => event.composedPath().includes(list),
      setHidden(hidden: boolean): void {
        if (hidden) {
          strip.remove();
          froedeUi.add(reopen);
        } else {
          reopen.remove();
          froedeUi.add(strip);
          rows[active]?.scrollIntoView({ block: "nearest" });
        }
      },
      setHistory(undoDepth: number, redoDepth: number): void {
        undo.disabled = undoDepth === 0;
        redo.disabled = redoDepth === 0;
      },
      setNote(note: PageNote | null): void {
        footer.hidden = note === null && reorderable;
        footer.replaceChildren();
        const line = (html: string): void => {
          const p = document.createElement("p");
          p.innerHTML = html;
          footer.append(p);
        };
        const text = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
        if (note) {
          const by = text(note.generatedBy);
          if (note.sourceReachable) {
            line(froedeI18n.t("<b>{by} makes this page.</b>", { by }));
            line(froedeI18n.t("Each edit is also saved where it comes from, when that place is clear."));
          } else {
            line(froedeI18n.t("<b>{by} makes this page, and running it again erases these edits.</b>", { by }));
            if (note.startIn && note.site) {
              const site = /\s/.test(note.site) ? `"${note.site}"` : note.site;
              line(froedeI18n.t('To keep them, start froede in <b class="plain">{folder}</b> with', { folder: text(note.startIn) }));
              const command = `--site ${site}`;
              const row = document.createElement("div");
              row.className = "command";
              const code = document.createElement("code");
              code.textContent = command;
              code.title = command;
              row.append(
                code,
                froedeUi.button(froedeI18n.t("Copy"), "copy", () => {
                  navigator.clipboard.writeText(command).then(
                    () => froedeUi.toast(froedeI18n.t("froede: copied")),
                    () => froedeUi.toast(froedeI18n.t("froede: the browser did not allow copying"), "bad"),
                  );
                }),
              );
              footer.append(row);
            }
          }
        } else if (!reorderable) {
          line(froedeI18n.t("Slides written in React are put in order in their own file."));
        }
      },
      destroy(): void {
        watcher?.disconnect();
        if (drawing) cancelIdleCallback(drawing);
        strip.remove();
        reopen.remove();
      },
    };
  }

  return { create };
})();

type FroedeSlidesPanel = ReturnType<typeof froedeSlides.create>;
