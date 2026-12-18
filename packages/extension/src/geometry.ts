/// <reference path="./types.d.ts" />
// Geometry between what the mouse says (screen pixels) and what gets written
// to the file (the element's own pixels). They only match on an unscaled page:
// a deck draws its slides at 1920x1080 and shrinks the stage to the window, so
// there a 100px drag is worth 150px or so in the file.
const froedeGeometry = (() => {
  /** How far the element travels on screen per 1px of its own x and y. */
  interface Basis {
    ax: number;
    ay: number;
    bx: number;
    by: number;
  }

  interface Axis {
    percent: number;
    px: number;
  }

  /**
   * Measured rather than derived: nudging the element and looking where it
   * went accounts for every transform, zoom or rotation above it without
   * having to know about any of them. Null when it does not move at all, which
   * is what happens to inline boxes and to elements whose position belongs to
   * an animation.
   */
  function basisOf(el: HTMLElement): Basis | null {
    const previous = el.style.getPropertyValue("translate");
    const transition = el.style.getPropertyValue("transition");
    const at = (value: string): DOMRect => {
      el.style.setProperty("translate", value);
      return el.getBoundingClientRect();
    };
    el.style.setProperty("transition", "none");
    const origin = at("0px 0px");
    const x = at("100px 0px");
    const y = at("0px 100px");
    restore(el, "translate", previous);
    void el.offsetWidth; // settle before transitions come back
    restore(el, "transition", transition);
    const basis = {
      ax: (x.left - origin.left) / 100,
      ay: (x.top - origin.top) / 100,
      bx: (y.left - origin.left) / 100,
      by: (y.top - origin.top) / 100,
    };
    return Math.abs(determinant(basis)) < 1e-6 ? null : basis;
  }

  function determinant(b: Basis): number {
    return b.ax * b.by - b.bx * b.ay;
  }

  /** Screen distance -> the element's own pixels. */
  function toLocal(b: Basis, dx: number, dy: number): { x: number; y: number } {
    const det = determinant(b);
    return {
      x: (dx * b.by - dy * b.bx) / det,
      y: (dy * b.ax - dx * b.ay) / det,
    };
  }

  /** How much bigger the element is drawn than its own pixels. */
  function scaleOf(b: Basis): { x: number; y: number } {
    return { x: Math.hypot(b.ax, b.ay), y: Math.hypot(b.bx, b.by) };
  }

  function restore(el: HTMLElement, property: string, value: string): void {
    if (value) el.style.setProperty(property, value);
    else el.style.removeProperty(property);
  }

  function parseAxis(text: string | undefined): Axis {
    const axis: Axis = { percent: 0, px: 0 };
    if (!text) return axis;
    const negative = /-\s+\d/.test(text) ? -1 : 1;
    const percent = text.match(/(-?\d*\.?\d+)%/);
    const px = text.match(/(-?\d*\.?\d+)px/);
    if (percent) axis.percent = parseFloat(percent[1]!);
    if (px) axis.px = parseFloat(px[1]!) * (percent ? negative : 1);
    return axis;
  }

  /** The element's current `translate`, whoever set it (a class, froede...). */
  function readTranslate(el: HTMLElement): { x: Axis; y: Axis } {
    const value = getComputedStyle(el).getPropertyValue("translate").trim();
    if (!value || value === "none") return { x: parseAxis(""), y: parseAxis("") };
    const parts = value.match(/calc\([^)]*\)|\S+/g) ?? [];
    return { x: parseAxis(parts[0]), y: parseAxis(parts[1]) };
  }

  function formatTranslate(base: { x: Axis; y: Axis }, dx: number, dy: number): string {
    const axis = (a: Axis, d: number): string => {
      const px = Math.round(a.px + d);
      if (!a.percent) return `${px}px`;
      if (px === 0) return `${a.percent}%`;
      return `calc(${a.percent}% ${px < 0 ? "-" : "+"} ${Math.abs(px)}px)`;
    };
    return `${axis(base.x, dx)} ${axis(base.y, dy)}`;
  }

  /**
   * Size in the element's own pixels, in the box its `width` property refers
   * to. Writing back the MEASURED size instead would also bake in the stage's
   * scale, and the padding of anything that is not border-box.
   */
  function ownSize(el: HTMLElement): { width: number; height: number } {
    const computed = getComputedStyle(el);
    const width = parseFloat(computed.width);
    const height = parseFloat(computed.height);
    if (Number.isFinite(width) && Number.isFinite(height)) return { width, height };
    return { width: el.offsetWidth || 0, height: el.offsetHeight || 0 };
  }

  /**
   * The same width as a share of whatever `%` resolves against here. Found by
   * trying it: the reference box depends on the parent's padding, on grid
   * areas and on positioning, and guessing it wrong makes the element jump the
   * moment the mouse is released. Null when no percentage reproduces it.
   */
  function widthAsPercent(el: HTMLElement, px: number): string | null {
    const previous = el.style.getPropertyValue("width");
    el.style.setProperty("width", "100%");
    const full = ownSize(el).width;
    let result: string | null = null;
    if (full > 0) {
      const candidate = `${Math.round((px / full) * 1000) / 10}%`;
      el.style.setProperty("width", candidate);
      if (Math.abs(ownSize(el).width - px) <= Math.max(1.5, full * 0.001)) result = candidate;
    }
    restore(el, "width", previous);
    return result;
  }

  return {
    basisOf,
    toLocal,
    scaleOf,
    restore,
    readTranslate,
    formatTranslate,
    ownSize,
    widthAsPercent,
  };
})();
