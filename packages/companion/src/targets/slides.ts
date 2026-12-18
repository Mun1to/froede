import { promises as fs } from "node:fs";
import path from "node:path";
import { FroedeError } from "../errors.js";
import { resolveInsideRoot } from "../fsGuard.js";
import { writeTracked } from "../history.js";
import { escapeHtmlAttr, withoutSpaces } from "../text.js";
import {
  descendants,
  elementChildren,
  locateStaticElement,
  textOf,
  type Parse5Node,
} from "./staticHtml.js";

const DRIFT =
  "that slide is not where the page says - the file changed underneath, reload the page and retry";

/**
 * One slide as it sits in the file: the whitespace and comments that belong to
 * it, then the element. Moving the whole piece is what keeps a deck readable
 * afterwards: the comment above a slide still describes that slide.
 */
interface SlideBlock {
  lead: string;
  element: string;
  /** A comment on the same line as the closing tag. */
  trail: string;
}

function attrOf(node: Parse5Node, name: string): string {
  return (node.attrs ?? []).find((a) => a.name === name)?.value ?? "";
}

function classesOf(node: Parse5Node): string[] {
  return attrOf(node, "class").split(/\s+/).filter(Boolean);
}

function headingOf(node: Parse5Node): string {
  for (const n of descendants(node)) {
    if (/^h[1-3]$/.test(n.tagName ?? "")) return textOf(n);
  }
  return "";
}

/** Length of a comment that closes the line `from` is on, if there is one. */
function sameLineComment(source: string, from: number): number {
  const rest = source.slice(from, from + 2_000);
  return rest.match(/^[ \t]*<!--(?:(?!-->)[^\r\n])*-->(?=[ \t]*(?:\r?\n|$))/)?.[0].length ?? 0;
}

/**
 * Adds or removes one class token in an element's own source text. Works on
 * the text rather than on parsed offsets because the copy of a slide has
 * already been rewritten by the time it gets here.
 */
function withClass(element: string, token: string, present: boolean): string {
  const attr = /^(<[^\s>]+(?:\s[^>]*?)?\sclass\s*=\s*)(["'])([^"']*)\2/;
  const match = element.match(attr);
  if (!match) {
    return present ? element.replace(/^<[^\s/>]+/, (tag) => `${tag} class="${token}"`) : element;
  }
  const classes = match[3]!.split(/\s+/).filter(Boolean);
  if (classes.includes(token) === present) return element;
  const next = present ? [...classes, token] : classes.filter((c) => c !== token);
  return match[1]! + match[2]! + next.join(" ") + match[2]! + element.slice(match[0].length);
}

/** CSS the page applies: its <style> blocks and the local files it links. */
async function pageCss(root: string, relFile: string, page: Parse5Node): Promise<string> {
  let css = "";
  let linked = 0;
  for (const node of descendants(page)) {
    if (node.tagName === "style") css += textOf(node) + "\n";
    if (node.tagName !== "link" || !/\bstylesheet\b/i.test(attrOf(node, "rel"))) continue;
    const href = attrOf(node, "href").split(/[?#]/)[0]!;
    if (!href || /^(?:[a-z]+:)?\/\//i.test(href) || linked++ >= 20) continue;
    const rel = href.startsWith("/") ? href.slice(1) : path.join(path.dirname(relFile), href);
    try {
      css += (await fs.readFile(await resolveInsideRoot(root, rel), "utf8")) + "\n";
    } catch {
      // not a local file we can read: nothing to learn from it
    }
  }
  return css;
}

const ID_LISTS = /^(?:for|aria-labelledby|aria-describedby|aria-controls|aria-owns|headers|list)$/;

/**
 * The copy of a slide gets its own ids, and its inner references follow them:
 * two elements with one id would make the copy's buttons and gradients act on
 * the original. An id the stylesheet selects on stays, because renaming it
 * would strip the copy of its looks, which is the one thing it must keep.
 */
function withFreshIds(
  element: string,
  node: Parse5Node,
  page: Parse5Node,
  css: string,
): string {
  const taken = new Set<string>();
  for (const n of descendants(page)) {
    const id = attrOf(n, "id");
    if (id) taken.add(id);
  }
  const own = [node, ...descendants(node)];
  const renamed = new Map<string, string>();
  for (const n of own) {
    const id = attrOf(n, "id");
    if (!id || renamed.has(id)) continue;
    const literal = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`#${literal}(?![\\w-])`).test(css)) continue;
    let fresh = `${id}-copy`;
    for (let i = 2; taken.has(fresh); i++) fresh = `${id}-copy${i}`;
    taken.add(fresh);
    renamed.set(id, fresh);
  }
  if (renamed.size === 0) return element;

  const rewrite = (name: string, value: string): string => {
    if (name === "id") return renamed.get(value) ?? value;
    if (ID_LISTS.test(name)) {
      return value.split(/(\s+)/).map((t) => renamed.get(t) ?? t).join("");
    }
    if (/^(?:xlink:)?href$/.test(name) && value.startsWith("#")) {
      const to = renamed.get(value.slice(1));
      return to ? `#${to}` : value;
    }
    return value.replace(/url\((["']?)#([^"')]+)\1\)/g, (whole, q: string, id: string) =>
      renamed.has(id) ? `url(${q}#${renamed.get(id)}${q})` : whole,
    );
  };

  const base = node.sourceCodeLocation!.startOffset;
  const edits: Array<{ from: number; to: number; text: string }> = [];
  for (const n of own) {
    const locations = n.sourceCodeLocation?.startTag?.attrs ?? {};
    for (const attr of n.attrs ?? []) {
      const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
      const loc = locations[name];
      const next = rewrite(name, attr.value);
      if (!loc || next === attr.value) continue;
      edits.push({
        from: loc.startOffset - base,
        to: loc.endOffset - base,
        text: `${name}="${escapeHtmlAttr(next)}"`,
      });
    }
  }
  edits.sort((a, b) => b.from - a.from);
  let out = element;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

export async function applySlideOp(options: {
  root: string;
  urlPath: string;
  containerPath: number[];
  slides: number[];
  op: "move" | "duplicate" | "delete";
  index: number;
  to?: number;
  activeClass?: string;
  expect: { tag: string; id: string; heading: string };
}): Promise<{ file: string }> {
  const { op, index, to, activeClass, expect } = options;
  const { absFile, relFile, source, page, node: container } = await locateStaticElement(
    options.root,
    options.urlPath,
    options.containerPath,
  );
  const children = elementChildren(container);
  const nodes: Parse5Node[] = [];
  options.slides.forEach((child, i) => {
    const node = children[child];
    const inOrder = i === 0 || child > options.slides[i - 1]!;
    if (!node?.sourceCodeLocation?.startTag || !inOrder) throw new FroedeError(DRIFT);
    nodes.push(node);
  });
  const target = nodes[index];
  if (
    !target ||
    target.tagName !== expect.tag.toLowerCase() ||
    attrOf(target, "id") !== expect.id ||
    // A script may animate or rewrite a title, and an id already settles it.
    (expect.id === "" && withoutSpaces(headingOf(target)) !== withoutSpaces(expect.heading))
  ) {
    throw new FroedeError(DRIFT);
  }

  const containerStart = container.sourceCodeLocation?.startTag?.endOffset;
  if (containerStart === undefined) throw new FroedeError("element has no source location");
  const endOf = (n: Parse5Node): number => {
    const end = n.sourceCodeLocation!.endOffset;
    return end + sameLineComment(source, end);
  };
  const starts = options.slides.map((child) => {
    const before = child > 0 ? children[child - 1] : undefined;
    return before?.sourceCodeLocation ? endOf(before) : containerStart;
  });
  const blocks: SlideBlock[] = nodes.map((n, i) => {
    const loc = n.sourceCodeLocation!;
    return {
      lead: source.slice(starts[i]!, loc.startOffset),
      element: source.slice(loc.startOffset, loc.endOffset),
      trail: source.slice(loc.endOffset, endOf(n)),
    };
  });
  // Elements between two slides that are not slides stay put: only the slides
  // around them change places.
  const gaps = nodes.map((n, i) => {
    const next = starts[i + 1];
    return next === undefined ? "" : source.slice(endOf(n), next);
  });
  const head = source.slice(0, starts[0]!);
  const tail = source.slice(endOf(nodes[nodes.length - 1]!));

  const firstIsMarked =
    activeClass !== undefined &&
    classesOf(nodes[0]!).includes(activeClass) &&
    nodes.slice(1).every((n) => !classesOf(n).includes(activeClass));

  if (op === "move") {
    if (to === undefined || to >= blocks.length) throw new FroedeError("no such position");
    if (to === index) throw new FroedeError("that slide is already there");
    const [moved] = blocks.splice(index, 1);
    blocks.splice(to, 0, moved!);
  } else if (op === "delete") {
    if (blocks.length < 2) throw new FroedeError("a deck needs at least one slide");
    blocks.splice(index, 1);
    const [orphan] = gaps.splice(index, 1);
    if (orphan) gaps[Math.max(0, index - 1)] += orphan;
  } else {
    const original = blocks[index]!;
    const css = await pageCss(options.root, relFile, page);
    blocks.splice(index + 1, 0, {
      // Its whitespace but not its comments: they tell the original's story.
      lead: original.lead.match(/\s*$/)![0],
      element: withFreshIds(original.element, target, page, css),
      trail: "",
    });
    gaps.splice(index, 0, "");
  }

  if (firstIsMarked) {
    blocks.forEach((b, i) => {
      b.element = withClass(b.element, activeClass, i === 0);
    });
  }

  const updated =
    head + blocks.map((b, i) => b.lead + b.element + b.trail + (gaps[i] ?? "")).join("") + tail;
  await writeTracked(absFile, source, updated);
  return { file: relFile };
}
