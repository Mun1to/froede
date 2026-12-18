import { promises as fs } from "node:fs";
import { parse } from "parse5";
import { sameCssValue } from "../cssValue.js";
import { FroedeError } from "../errors.js";
import { resolveInsideRoot } from "../fsGuard.js";
import { writeTracked } from "../history.js";
import type { ContentToken } from "froede-protocol";
import {
  deleteRangeOnItsLine,
  escapeHtmlAttr,
  escapeHtmlText,
  matchLineEndings,
  normalizeText,
  spliceKeepingPadding,
} from "../text.js";
import { parseStyleAttr, patchStyleAttr } from "../styleAttr.js";

interface AttrLocation {
  startOffset: number;
  endOffset: number;
}

export interface Parse5Node {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string; prefix?: string }[];
  childNodes?: Parse5Node[];
  sourceCodeLocation?: {
    startOffset: number;
    endOffset: number;
    startTag?: { startOffset: number; endOffset: number; attrs?: Record<string, AttrLocation> };
    endTag?: { startOffset: number; endOffset: number };
  } | null;
}

function isElement(node: Parse5Node): boolean {
  return typeof node.tagName === "string";
}

export function elementChildren(node: Parse5Node): Parse5Node[] {
  return (node.childNodes ?? []).filter(isElement);
}

/**
 * The .html file behind a URL pathname, as a path relative to `root` plus its
 * checked absolute path. Servers that hide the extension (`npx serve` does it
 * by default) ask for `/about`, so that also finds about.html.
 */
export async function locatePage(
  root: string,
  urlPath: string,
): Promise<{ absFile: string; relFile: string }> {
  const clean = decodeURIComponent(urlPath.split("?")[0]!.split("#")[0]!);
  const rel = clean.replace(/^\/+/, "");
  let candidates = [rel];
  if (rel === "" || rel.endsWith("/")) candidates = [rel + "index.html"];
  else if (!/\.html?$/i.test(rel)) {
    if (/\.\w+$/.test(rel)) {
      throw new FroedeError("static target only supports .html pages (got " + rel + ")");
    }
    candidates = [`${rel}.html`, `${rel}/index.html`];
  }
  let failure: unknown;
  for (const relFile of candidates) {
    try {
      return { absFile: await resolveInsideRoot(root, relFile), relFile };
    } catch (err) {
      failure ??= err;
    }
  }
  throw failure;
}

export interface LocatedStaticElement {
  absFile: string;
  relFile: string;
  source: string;
  /** The <html> element of the whole page. */
  page: Parse5Node;
  node: Parse5Node;
}

/** What `textContent` would return in the browser. */
export function textOf(node: Parse5Node): string {
  if (node.nodeName === "#text") return node.value ?? "";
  return (node.childNodes ?? []).map(textOf).join("");
}

/** Every descendant, in document order, without the node itself. */
export function* descendants(node: Parse5Node): Generator<Parse5Node> {
  for (const child of node.childNodes ?? []) {
    yield child;
    yield* descendants(child);
  }
}

export async function locateStaticElement(
  root: string,
  urlPath: string,
  domPath: number[],
): Promise<LocatedStaticElement> {
  const { absFile, relFile } = await locatePage(root, urlPath);
  const source = await fs.readFile(absFile, "utf8");

  const document = parse(source, { sourceCodeLocationInfo: true }) as unknown as Parse5Node;
  const htmlEl = (document.childNodes ?? []).find((n) => n.tagName === "html");
  if (!htmlEl) throw new FroedeError("could not parse the HTML document");

  // parse5 builds the tree with the same WHATWG algorithm as the browser,
  // so walking the same element-only child indices lands on the same node.
  let node = htmlEl;
  for (const index of domPath) {
    const children = elementChildren(node);
    const next = children[index];
    if (!next) {
      throw new FroedeError(
        "target element not found - the page DOM is out of sync with the file on disk (reload the page)",
      );
    }
    node = next;
  }
  return { absFile, relFile, source, page: htmlEl, node };
}

export async function applyStaticTextEdit(options: {
  root: string;
  urlPath: string;
  domPath: number[];
  previousText: string;
  newText: string;
}): Promise<{ file: string }> {
  const { absFile, relFile, source, node } = await locateStaticElement(
    options.root,
    options.urlPath,
    options.domPath,
  );

  if (elementChildren(node).length > 0) {
    throw new FroedeError("element is not a simple text element");
  }
  const textNodes = (node.childNodes ?? []).filter(
    (n) => n.nodeName === "#text" && normalizeText(n.value ?? "") !== "",
  );
  if (textNodes.length !== 1) {
    throw new FroedeError("element is not a simple text element");
  }
  const textNode = textNodes[0]!;
  const loc = textNode.sourceCodeLocation;
  if (!loc) throw new FroedeError("element has no source location");

  if (normalizeText(textNode.value ?? "") !== normalizeText(options.previousText)) {
    throw new FroedeError(
      "text mismatch - the source file changed underneath, reload the page and retry",
    );
  }

  const updated = spliceKeepingPadding(
    source,
    loc.startOffset,
    loc.endOffset,
    matchLineEndings(escapeHtmlText(options.newText), source),
  );
  await writeTracked(absFile, source, updated);
  return { file: relFile };
}

/**
 * Rewrites the inside of an element that mixes text and inline tags. Tags are
 * copied byte for byte from the file and so is every text the user left
 * alone; only the pieces that changed are written anew.
 */
export async function applyStaticContentEdit(options: {
  root: string;
  urlPath: string;
  domPath: number[];
  previousText: string;
  nodeCount: number;
  tokens: ContentToken[];
}): Promise<{ file: string }> {
  const { absFile, relFile, source, node } = await locateStaticElement(
    options.root,
    options.urlPath,
    options.domPath,
  );
  const loc = node.sourceCodeLocation;
  if (!loc?.startTag) throw new FroedeError("element has no source location");

  const all = [...descendants(node)];
  const nodes = all.filter((n) => n.nodeName !== "#text");
  const texts = all.filter((n) => n.nodeName === "#text");
  if (
    nodes.length !== options.nodeCount ||
    normalizeText(textOf(node)) !== normalizeText(options.previousText)
  ) {
    throw new FroedeError(
      "text mismatch - the source file changed underneath, reload the page and retry",
    );
  }

  const unmatched = "could not match the edited text to the file - reload the page and retry";
  const used = new Set<number>();
  const stack: number[] = [];
  let inner = "";
  for (const token of options.tokens) {
    if ("text" in token) {
      const kept = token.keep === undefined ? undefined : texts[token.keep];
      const keptLoc = kept?.sourceCodeLocation;
      if (token.keep !== undefined && !keptLoc) throw new FroedeError(unmatched);
      if (keptLoc && normalizeText(kept?.value ?? "") === normalizeText(token.text)) {
        inner += source.slice(keptLoc.startOffset, keptLoc.endOffset);
      } else {
        inner += matchLineEndings(escapeHtmlText(token.text), source);
      }
    } else if ("open" in token) {
      const opened = nodes[token.open]?.sourceCodeLocation;
      if (!opened || used.has(token.open)) throw new FroedeError(unmatched);
      used.add(token.open);
      stack.push(token.open);
      const tag = opened.startTag ?? opened; // comments have no tags of their own
      inner += source.slice(tag.startOffset, tag.endOffset);
    } else {
      if (stack.pop() !== token.close) throw new FroedeError(unmatched);
      const end = nodes[token.close]?.sourceCodeLocation?.endTag;
      if (end) inner += source.slice(end.startOffset, end.endOffset);
    }
  }
  if (stack.length > 0) throw new FroedeError(unmatched);

  const innerEnd = loc.endTag?.startOffset ?? loc.endOffset;
  const updated = source.slice(0, loc.startTag.endOffset) + inner + source.slice(innerEnd);
  await writeTracked(absFile, source, updated);
  return { file: relFile };
}

/** Where to splice in a brand new style="..." attribute on the opening tag. */
function insertNewAttr(source: string, startTag: NonNullable<Parse5Node["sourceCodeLocation"]>["startTag"], attrText: string): string {
  const attrLocs = Object.values(startTag?.attrs ?? {});
  if (attrLocs.length > 0) {
    const insertAt = Math.min(...attrLocs.map((a) => a.startOffset));
    return source.slice(0, insertAt) + attrText + " " + source.slice(insertAt);
  }
  // No existing attributes: insert right before the tag's closing `>`.
  const insertAt = (startTag?.endOffset ?? source.length) - 1;
  return source.slice(0, insertAt) + " " + attrText + source.slice(insertAt);
}

export async function applyStaticStyleEdit(options: {
  root: string;
  urlPath: string;
  domPath: number[];
  previousStyle?: Record<string, string>;
  style: Record<string, string>;
}): Promise<{ file: string }> {
  const { absFile, relFile, source, node } = await locateStaticElement(
    options.root,
    options.urlPath,
    options.domPath,
  );
  const startTag = node.sourceCodeLocation?.startTag;
  if (!startTag) throw new FroedeError("element has no source location");

  const styleAttrLoc = startTag.attrs?.style;
  const currentStyle = (node.attrs ?? []).find((a) => a.name === "style")?.value ?? "";
  const existing = styleAttrLoc ? parseStyleAttr(currentStyle) : {};

  for (const key of Object.keys(options.style)) {
    const expected = options.previousStyle?.[key] ?? "";
    if (!sameCssValue(key, existing[key] ?? "", expected)) {
      throw new FroedeError(
        "style mismatch - the source file changed underneath, reload the page and retry",
      );
    }
  }

  const attrText = `style="${escapeHtmlAttr(patchStyleAttr(currentStyle, options.style))}"`;

  const updated = styleAttrLoc
    ? source.slice(0, styleAttrLoc.startOffset) + attrText + source.slice(styleAttrLoc.endOffset)
    : insertNewAttr(source, startTag, attrText);

  await writeTracked(absFile, source, updated);
  return { file: relFile };
}

export async function applyStaticAttrEdit(options: {
  root: string;
  urlPath: string;
  domPath: number[];
  name: string;
  previousValue: string;
  newValue: string;
}): Promise<{ file: string }> {
  const { absFile, relFile, source, node } = await locateStaticElement(
    options.root,
    options.urlPath,
    options.domPath,
  );
  const startTag = node.sourceCodeLocation?.startTag;
  if (!startTag) throw new FroedeError("element has no source location");

  const attrLoc = startTag.attrs?.[options.name];
  // parse5 decodes entities in attr values, matching el.getAttribute() in
  // the browser, so this comparison is apples to apples.
  const current = (node.attrs ?? []).find((a) => a.name === options.name)?.value ?? "";
  if (current !== options.previousValue) {
    throw new FroedeError(
      "attribute mismatch - the source file changed underneath, reload the page and retry",
    );
  }

  const attrText = `${options.name}="${escapeHtmlAttr(options.newValue)}"`;
  const updated = attrLoc
    ? source.slice(0, attrLoc.startOffset) + attrText + source.slice(attrLoc.endOffset)
    : insertNewAttr(source, startTag, attrText);

  await writeTracked(absFile, source, updated);
  return { file: relFile };
}

export async function applyStaticDelete(options: {
  root: string;
  urlPath: string;
  domPath: number[];
  previousTag: string;
}): Promise<{ file: string }> {
  const { absFile, relFile, source, node } = await locateStaticElement(
    options.root,
    options.urlPath,
    options.domPath,
  );
  const loc = node.sourceCodeLocation;
  if (!loc) throw new FroedeError("element has no source location");
  if ((node.tagName ?? "").toLowerCase() !== options.previousTag.toLowerCase()) {
    throw new FroedeError(
      "element mismatch - the source file changed underneath, reload the page and retry",
    );
  }
  const updated = deleteRangeOnItsLine(source, loc.startOffset, loc.endOffset);
  await writeTracked(absFile, source, updated);
  return { file: relFile };
}
