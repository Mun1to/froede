/// <reference path="./types.d.ts" />
// Presentations. Recognises a deck written in plain HTML (no framework
// needed), moves between its slides, and draws a live miniature of each one.
const froedeDeck = (() => {
  /** What the page changes on a slide to show or hide it. */
  interface Marker {
    /** Class only the visible slide has (`active`, `on`...). */
    on?: string;
    /** Class only hidden slides have (`hidden`...). */
    off?: string;
    hidden?: boolean;
    attributes: Array<{ name: string; on: string | null; off: string | null }>;
    styles: Array<{ name: string; on: string; off: string }>;
  }

  interface Deck {
    /** "single": one slide at a time. "scroll": all of them, one under another. */
    kind: "single" | "scroll";
    container: Element;
    slides: HTMLElement[];
    marker: Marker;
  }

  /** Undoes froede's own shrinking of the page, so sizes compare to the window. */
  type Unframe = (r: DOMRect) => { left: number; top: number; width: number; height: number };

  const HINT = /(^|[-_\s])(slides?|deck|diapo(sitiva)?s?|presentation|step)([-_\s]|$)/i;
  const NOT_SLIDES = /^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT|META|BR|HR|P|SPAN|A|LI|TD|TR|OPTION|IMG|BUTTON|INPUT|LABEL)$/i;

  function isShown(el: Element): boolean {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility !== "visible") return false;
    if (parseFloat(style.opacity) < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  /** Share of the window an element covers. */
  function coverage(r: ReturnType<Unframe>): number {
    const w = Math.min(r.left + r.width, innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.top + r.height, innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? (w * h) / (innerWidth * innerHeight) : 0;
  }

  function hinted(el: Element): boolean {
    return HINT.test(el.getAttribute("class") ?? "") || HINT.test(el.id);
  }

  /** Sibling sets that could be the slides: same tag, or same tag and class. */
  function* groupsOf(parent: Element): Generator<HTMLElement[]> {
    const byTag = new Map<string, HTMLElement[]>();
    for (const child of parent.children) {
      if (NOT_SLIDES.test(child.tagName) || child.hasAttribute("data-froede-ui")) continue;
      const list = byTag.get(child.tagName) ?? [];
      list.push(child as HTMLElement);
      byTag.set(child.tagName, list);
    }
    for (const list of byTag.values()) {
      if (list.length < 2) continue;
      yield list;
      const classes = new Map<string, number>();
      for (const el of list) {
        for (const c of el.classList) classes.set(c, (classes.get(c) ?? 0) + 1);
      }
      const shared = [...classes]
        .filter(([, n]) => n >= 2 && n < list.length)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      for (const [c] of shared) yield list.filter((el) => el.classList.contains(c));
    }
  }

  function pageScrolls(): boolean {
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc.scrollHeight <= innerHeight * 1.15) return false;
    return ![document.documentElement, document.body].some(
      (el) => getComputedStyle(el).overflowY === "hidden",
    );
  }

  /**
   * Elements that could hold the slides, outermost first. Whatever holds a
   * slide the size of the window is that big itself, or has no size at all
   * because its children are positioned; everything else is skipped with all
   * its contents, which on a long deck is nearly the whole page.
   */
  function* containers(unframe: Unframe): Generator<Element> {
    const queue: Element[] = [document.body];
    for (let el = queue.shift(); el; el = queue.shift()) {
      if (el.childElementCount > 1) yield el;
      for (const child of el.children) {
        if (child.childElementCount === 0 || !(child instanceof HTMLElement)) continue;
        const r = unframe(child.getBoundingClientRect());
        if (r.width * r.height < 4 || coverage(r) > 0.3) {
          if (getComputedStyle(child).display !== "none") queue.push(child);
        }
      }
    }
  }

  /**
   * A deck is judged by how it behaves, not by its class names: siblings of
   * which exactly one fills the window while the page itself does not scroll.
   * Slides that scroll one under another look the same as the sections of any
   * landing page, so those do need a name or scroll snapping to count.
   */
  function find(unframe: Unframe = (r) => r): Deck | null {
    let best: { deck: Omit<Deck, "marker">; score: number } | null = null;
    const scrolls = pageScrolls();
    for (const parent of containers(unframe)) {
      for (const slides of groupsOf(parent)) {
        const hint = hinted(slides[0]!) || hinted(parent);
        const shown = slides.filter(isShown);
        const rects = shown.map((el) => unframe(el.getBoundingClientRect()));
        const inView = rects.filter((r) => coverage(r) > 0.02);
        let kind: Deck["kind"] | null = null;
        let covered = 0;
        if (inView.length === 1 && !scrolls && slides.length >= (hint ? 2 : 3)) {
          const r = inView[0]!;
          covered = coverage(r);
          const fills = r.width >= innerWidth * 0.9 || r.height >= innerHeight * 0.85;
          if (fills && covered >= 0.4) kind = "single";
        }
        if (!kind && shown.length === slides.length && slides.length >= (hint ? 2 : 3)) {
          const snaps = slides.every((el) => getComputedStyle(el).scrollSnapAlign !== "none");
          const named = slides.every((el) => /(^|[-_\s])(slide|diapo)/i.test(el.className));
          const { width, height } = rects[0]!;
          const alike = rects.every(
            (r) => Math.abs(r.width - width) <= width * 0.03 && Math.abs(r.height - height) <= height * 0.03,
          );
          if ((snaps || named) && alike && width >= innerWidth * 0.4 && height >= innerHeight * 0.4) {
            kind = "scroll";
            covered = 0.5;
          }
        }
        if (!kind) continue;
        const score = slides.length * covered * (hint ? 2 : 1);
        if (!best || score > best.score) best = { deck: { kind, container: parent, slides }, score };
      }
    }
    if (!best) return null;
    return { ...best.deck, marker: { attributes: [], styles: [] } };
  }

  function activeIndex(deck: Deck): number {
    let best = -1;
    let most = 0;
    deck.slides.forEach((el, i) => {
      if (!isShown(el)) return;
      let covered = coverage(el.getBoundingClientRect());
      if (deck.marker.on && el.classList.contains(deck.marker.on)) covered += 0.001;
      if (covered > most) {
        most = covered;
        best = i;
      }
    });
    return best;
  }

  /**
   * Works out what makes a slide visible by trying: take a class away and see
   * whether the slide disappears. Comparing the classes of two slides is not
   * enough, they also differ in the ones that style them.
   */
  function learnMarker(deck: Deck): void {
    if (deck.kind !== "single") return;
    const on = deck.slides[activeIndex(deck)];
    const off = deck.slides.find((s) => s !== on && !isShown(s));
    if (!on || !off) return;
    const marker: Marker = { attributes: [], styles: [] };
    const flips = (el: HTMLElement, other: HTMLElement, wantShown: boolean): string | undefined => {
      const original = el.getAttribute("class") ?? "";
      for (const c of [...el.classList]) {
        if (other.classList.contains(c) || c.startsWith("froede-")) continue;
        el.classList.remove(c);
        const now = isShown(el);
        el.setAttribute("class", original);
        if (now === wantShown) return c;
      }
      return undefined;
    };
    marker.on = flips(on, off, false);
    marker.off = flips(off, on, true);
    if (off.hasAttribute("hidden") && !on.hasAttribute("hidden")) marker.hidden = true;
    for (const name of ["aria-hidden", "aria-current", "data-active", "data-state", "inert"]) {
      const a = on.getAttribute(name);
      const b = off.getAttribute(name);
      if (a !== b) marker.attributes.push({ name, on: a, off: b });
    }
    for (const name of ["display", "visibility", "opacity", "transform", "z-index", "pointer-events"]) {
      const a = on.style.getPropertyValue(name);
      const b = off.style.getPropertyValue(name);
      if (a !== b) marker.styles.push({ name, on: a, off: b });
    }
    deck.marker = marker;
  }

  /** Dresses an element as the visible slide, or as a hidden one. */
  function mark(el: HTMLElement, marker: Marker, visible: boolean): void {
    if (marker.on) el.classList.toggle(marker.on, visible);
    if (marker.off) el.classList.toggle(marker.off, !visible);
    if (marker.hidden) el.toggleAttribute("hidden", !visible);
    for (const a of marker.attributes) {
      const value = visible ? a.on : a.off;
      if (value === null) el.removeAttribute(a.name);
      else el.setAttribute(a.name, value);
    }
    for (const s of marker.styles) {
      froedeGeometry.restore(el, s.name, visible ? s.on : s.off);
    }
  }

  /** The address of another slide, if the deck keeps the current one in it. */
  function hashFor(deck: Deck, from: number, to: number): string | null {
    const hash = decodeURIComponent(location.hash);
    if (hash.length < 2) return null;
    const own = deck.slides[from]?.id;
    if (own && hash === `#${own}`) {
      const id = deck.slides[to]?.id;
      return id ? `#${id}` : null;
    }
    const numbered = hash.match(/^(#.*?)(\d+)$/);
    if (!numbered) return null;
    const base = Number(numbered[2]) - from;
    return base === 0 || base === 1 ? `${numbered[1]}${to + base}` : null;
  }

  const nextFrame = (): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, 60);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });

  async function viaHash(hash: string): Promise<void> {
    await new Promise<void>((resolve) => {
      // Added now, so it runs after the page's own hashchange listeners.
      addEventListener("hashchange", () => resolve(), { once: true });
      setTimeout(resolve, 200);
      location.replace(hash);
    });
    await nextFrame();
  }

  const KEY_CODES: Record<string, number> = {
    ArrowRight: 39,
    ArrowLeft: 37,
    PageDown: 34,
    PageUp: 33,
  };

  /**
   * Goes to a slide the way the deck itself would, so its own counter, its
   * progress bar and its address stay right: through the address if it has
   * one, else pressing its keys. Only when neither works are the classes
   * swapped from outside.
   */
  async function goTo(
    deck: Deck,
    to: number,
    press: (event: KeyboardEvent, on: Element) => void,
  ): Promise<boolean> {
    const target = deck.slides[to];
    if (!target) return false;
    if (deck.kind === "scroll") {
      target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      return true;
    }
    let from = activeIndex(deck);
    if (from === to) return true;

    const hash = hashFor(deck, from, to);
    if (hash) {
      await viaHash(hash);
      from = activeIndex(deck);
      if (from === to) return true;
    }

    const pairs = [
      ["ArrowRight", "ArrowLeft"],
      ["PageDown", "PageUp"],
    ] as const;
    for (const [forward, back] of pairs) {
      let stuck = 0;
      // A few dead presses are normal: decks reveal bullets one by one.
      while (from !== to && from !== -1 && stuck < 6) {
        const key = to > from ? forward : back;
        const init = { key, code: key, keyCode: KEY_CODES[key], bubbles: true, cancelable: true };
        press(new KeyboardEvent("keydown", init), deck.slides[from]!);
        press(new KeyboardEvent("keyup", init), deck.slides[from]!);
        let now = activeIndex(deck);
        if (now === from) {
          await nextFrame();
          now = activeIndex(deck);
        }
        stuck = now === from ? stuck + 1 : 0;
        from = now;
      }
      if (from === to) return true;
    }

    deck.slides.forEach((el, i) => mark(el, deck.marker, i === to));
    return activeIndex(deck) === to;
  }

  function headingOf(slide: Element): string {
    return slide.querySelector("h1, h2, h3")?.textContent ?? "";
  }

  /** What to call a slide out loud: its heading, or how its text begins. */
  function titleOf(slide: Element): string {
    const text = (headingOf(slide) || slide.textContent || "").replace(/\s+/g, " ").trim();
    return text.length > 70 ? `${text.slice(0, 67)}...` : text;
  }

  // ---- miniatures ------------------------------------------------------------

  /** Jumps every CSS animation to its last frame, in the page and in miniatures. */
  const STILL = `animation-duration: 1ms !important; animation-delay: 0s !important;
    animation-iteration-count: 1 !important; animation-play-state: running !important;
    transition: none !important;`;
  /**
   * Matches everything, but outranks the page's own `!important` rules: decks
   * that get the next slide ready in advance keep it paused at its first frame.
   */
  const ALL = ["", "::before", "::after"].map((p) => `*:not(#froede#still)${p}`);

  let sheets: CSSStyleSheet[] | null = null;

  /** Selectors that name the document itself have nothing to match in a miniature. */
  function rehome(selector: string): string {
    return selector
      .replace(/:root\b/g, ".froede-html")
      .replace(/(^|[\s,>+~(])(html|body)(?=$|[\s,>+~.#:[)])/gi, (_m, before: string, tag: string) =>
        `${before}.froede-${tag.toLowerCase()}`,
      );
  }

  function ruleText(rule: CSSRule): string {
    if (rule instanceof CSSFontFaceRule || rule instanceof CSSKeyframeRule) return "";
    if (rule instanceof CSSKeyframesRule) return rule.cssText;
    if (rule instanceof CSSImportRule) {
      return rule.styleSheet ? rulesText(rule.styleSheet.cssRules) : "";
    }
    if (rule instanceof CSSStyleRule) {
      return rehome(rule.selectorText) + rule.cssText.slice(rule.cssText.indexOf("{"));
    }
    const nested = (rule as CSSGroupingRule).cssRules;
    if (!nested) return rule.cssText;
    return `${rule.cssText.slice(0, rule.cssText.indexOf("{"))} { ${rulesText(nested)} }`;
  }

  function rulesText(rules: CSSRuleList): string {
    return [...rules].map(ruleText).join("\n");
  }

  function pageSheets(): CSSStyleSheet[] {
    if (sheets) return sheets;
    sheets = [];
    for (const sheet of document.styleSheets) {
      if ((sheet.ownerNode as Element | null)?.id === "froede-style") continue;
      try {
        const copy = new CSSStyleSheet({
          baseURL: sheet.href ?? document.baseURI,
          media: sheet.media.mediaText,
        });
        copy.replaceSync(rulesText(sheet.cssRules));
        sheets.push(copy);
      } catch {
        // another origin's stylesheet: the browser does not let us read it
      }
    }
    const still = new CSSStyleSheet();
    still.replaceSync(`${ALL.join(", ")} { ${STILL} }`);
    sheets.push(still);
    return sheets;
  }

  /** A copy that only has to look right: nothing in it plays, loads late or runs. */
  function lifeless(original: HTMLElement): HTMLElement {
    const canvases = [...original.querySelectorAll("canvas")];
    const copy = original.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("canvas").forEach((canvas, i) => {
      try {
        canvas.getContext("2d")?.drawImage(canvases[i]!, 0, 0);
      } catch {
        // an empty canvas is fine in a miniature
      }
    });
    copy
      .querySelectorAll("script, audio, source, track, animate, animateMotion, animateTransform, set")
      .forEach((el) => el.remove());
    for (const frame of copy.querySelectorAll("iframe, object, embed")) {
      const box = document.createElement("div");
      box.className = frame.className;
      box.style.cssText = (frame as HTMLElement).style.cssText;
      frame.replaceWith(box);
    }
    for (const el of copy.querySelectorAll<HTMLElement>("img, video")) {
      // Decks that load pictures as they come closer park them here.
      for (const name of ["src", "srcset", "poster"]) {
        const parked = el.getAttribute(`data-${name}`);
        if (parked && !el.getAttribute(name)) el.setAttribute(name, parked);
      }
      el.removeAttribute("loading");
      if (el.tagName === "VIDEO") {
        el.removeAttribute("src");
        el.removeAttribute("autoplay");
      }
    }
    for (const el of [copy, ...copy.querySelectorAll("[class*='froede-'], [contenteditable]")]) {
      for (const c of [...el.classList]) if (c.startsWith("froede-")) el.classList.remove(c);
      el.removeAttribute("contenteditable");
    }
    return copy;
  }

  function shell(original: Element, extraClass: string): HTMLElement {
    const box = document.createElement("div");
    for (const { name, value } of original.attributes) {
      if (name === "style" || name === "id" || name.startsWith("on")) continue;
      box.setAttribute(name, value);
    }
    box.classList.remove("froede-deck");
    if (extraClass) box.classList.add(extraClass);
    return box;
  }

  const FILL = "position:absolute!important;left:0!important;top:0!important;right:auto!important;bottom:auto!important;margin:0!important;transform:none!important;translate:none!important;scale:none!important;zoom:1!important;";

  /** A slide's size in its own pixels. */
  function slideSize(deck: Deck): { width: number; height: number } {
    const active = deck.slides[Math.max(0, activeIndex(deck))]!;
    const width = active.offsetWidth;
    const height = active.offsetHeight;
    if (width && height) return { width, height };
    const r = active.getBoundingClientRect();
    return { width: r.width || 1920, height: r.height || 1080 };
  }

  /**
   * Draws a slide into `host`, `width` pixels wide. It is the slide itself, not
   * a screenshot: the same markup with the page's own styles, inside a shadow
   * root so that ids, classes and scripts of the page never meet the copy.
   */
  function draw(deck: Deck, index: number, host: HTMLElement, width: number): void {
    const size = slideSize(deck);
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = pageSheets();
    const scale = width / size.width;
    host.style.height = `${Math.round(size.height * scale)}px`;

    const box = `${FILL}width:${size.width}px!important;height:${size.height}px!important;max-width:none!important;max-height:none!important;min-width:0!important;min-height:0!important;`;
    const plain = `${box}display:block!important;padding:0!important;opacity:1!important;visibility:visible!important;`;
    const page = shell(document.documentElement, "froede-html");
    page.style.cssText = `${plain}overflow:hidden!important;transform:scale(${scale})!important;transform-origin:0 0!important;pointer-events:none!important;`;
    const body = shell(document.body, "froede-body");
    body.style.cssText = plain;
    page.append(body);

    let inner: HTMLElement = body;
    const chain: Element[] = [];
    for (let el: Element | null = deck.container; el && el !== document.body; el = el.parentElement) {
      chain.unshift(el);
    }
    for (const el of chain) {
      const level = el.cloneNode(false) as HTMLElement;
      level.style.cssText += plain;
      inner.append(level);
      inner = level;
    }
    const slide = lifeless(deck.slides[index]!);
    mark(slide, deck.marker, true);
    slide.style.cssText += `;${box}box-sizing:border-box!important;opacity:1!important;visibility:visible!important;`;
    inner.append(slide);
    root.replaceChildren(page);
    if (getComputedStyle(slide).display === "none") {
      const active = deck.slides[activeIndex(deck)];
      slide.style.setProperty("display", active ? getComputedStyle(active).display : "block", "important");
    }
  }

  return {
    find,
    learnMarker,
    activeIndex,
    goTo,
    headingOf,
    titleOf,
    draw,
    hashFor,
    stillRule: (scope: string): string =>
      `${ALL.map((all) => `${scope} ${all}`).join(", ")} { ${STILL} }`,
    forgetStyles: (): void => {
      sheets = null;
    },
  };
})();

type FroedeDeck = NonNullable<ReturnType<typeof froedeDeck.find>>;
