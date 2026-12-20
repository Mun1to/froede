import { parse } from "parse5";
import { sameCssValue } from "./cssValue.js";
import { FroedeError } from "./errors.js";
import { parseStyleAttr, patchStyleAttr } from "./styleAttr.js";
import {
  deleteRangeOnItsLine,
  escapeHtmlAttr,
  escapeHtmlText,
  matchLineEndings,
  normalizeText,
  spliceKeepingPadding,
} from "./text.js";

// Everything here works on a string and returns a string. Reading and writing
// the file, and remembering how to undo, belong to whoever calls: the
// companion does it with the disk, the extension with a file the user picked.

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

/** What an edit says about a token of an element with inline tags inside. */
export type ContentTokenLike =
  | { text: string; keep?: number }
  | { open: number }
  | { close: number };

function isElement(node: Parse5Node): boolean {
  return typeof node.tagName === "string";
}

export function elementChildren(node: Parse5Node): Parse5Node[] {
  return (node.childNodes ?? []).filter(isElement);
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

export interface LocatedNode {
  /** The <html> element of the whole page. */
  page: Parse5Node;
  node: Parse5Node;
}

/** Parses a page and walks the same element-only indices the browser counted. */
export function locateNode(source: string, domPath: number[]): LocatedNode {
  const document = parse(source, { sourceCodeLocationInfo: true }) as unknown as Parse5Node;
  const htmlEl = (document.childNodes ?? []).find((n) => n.tagName === "html");
  if (!htmlEl) throw new FroedeError("could not parse the HTML document");

  // parse5 builds the tree with the same WHATWG algorithm as the browser,
  // so walking the same element-only child indices lands on the same node.
  let node = htmlEl;
  for (const index of domPath) {
    const next = elementChildren(node)[index];
    if (!next) {
      throw new FroedeError(
        "target element not found - the page DOM is out of sync with the file on disk (reload the page)",
      );
    }
    node = next;
  }
  return { page: htmlEl, node };
}

export function editText(
  source: string,
  options: { domPath: number[]; previousText: string; newText: string },
): string {
  const { node } = locateNode(source, options.domPath);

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

  return spliceKeepingPadding(
    source,
    loc.startOffset,
    loc.endOffset,
    matchLineEndings(escapeHtmlText(options.newText), source),
  );
}

/**
 * Rewrites the inside of an element that mixes text and inline tags. Tags are
 * copied byte for byte from the file and so is every text the user left
 * alone; only the pieces that changed are written anew.
 */
export function editContent(
  source: string,
  options: {
    domPath: number[];
    previousText: string;
    nodeCount: number;
    tokens: ContentTokenLike[];
  },
): string {
  const { node } = locateNode(source, options.domPath);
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
  return source.slice(0, loc.startTag.endOffset) + inner + source.slice(innerEnd);
}

/** Where to splice in a brand new attribute on the opening tag. */
function insertNewAttr(
  source: string,
  startTag: NonNullable<Parse5Node["sourceCodeLocation"]>["startTag"],
  attrText: string,
): string {
  const attrLocs = Object.values(startTag?.attrs ?? {});
  if (attrLocs.length > 0) {
    const insertAt = Math.min(...attrLocs.map((a) => a.startOffset));
    return source.slice(0, insertAt) + attrText + " " + source.slice(insertAt);
  }
  // No existing attributes: insert right before the tag's closing `>`.
  const insertAt = (startTag?.endOffset ?? source.length) - 1;
  return source.slice(0, insertAt) + " " + attrText + source.slice(insertAt);
}

export function editStyle(
  source: string,
  options: {
    domPath: number[];
    previousStyle?: Record<string, string>;
    style: Record<string, string>;
  },
): string {
  const { node } = locateNode(source, options.domPath);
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
  return styleAttrLoc
    ? source.slice(0, styleAttrLoc.startOffset) + attrText + source.slice(styleAttrLoc.endOffset)
    : insertNewAttr(source, startTag, attrText);
}

export function editAttr(
  source: string,
  options: { domPath: number[]; name: string; previousValue: string; newValue: string },
): string {
  const { node } = locateNode(source, options.domPath);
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
  return attrLoc
    ? source.slice(0, attrLoc.startOffset) + attrText + source.slice(attrLoc.endOffset)
    : insertNewAttr(source, startTag, attrText);
}

export function deleteElement(
  source: string,
  options: { domPath: number[]; previousTag: string },
): string {
  const { node } = locateNode(source, options.domPath);
  const loc = node.sourceCodeLocation;
  if (!loc) throw new FroedeError("element has no source location");
  if ((node.tagName ?? "").toLowerCase() !== options.previousTag.toLowerCase()) {
    throw new FroedeError(
      "element mismatch - the source file changed underneath, reload the page and retry",
    );
  }
  return deleteRangeOnItsLine(source, loc.startOffset, loc.endOffset);
}

/**
 * Puts a copy of an element right after it. The copy is the element's own
 * bytes, so whatever the author wrote (comments, odd spacing) comes along; it
 * sits on its own line with the same indentation when the original did.
 */
export function duplicateElement(
  source: string,
  options: { domPath: number[]; previousTag: string },
): string {
  const { node } = locateNode(source, options.domPath);
  const loc = node.sourceCodeLocation;
  if (!loc) throw new FroedeError("element has no source location");
  if ((node.tagName ?? "").toLowerCase() !== options.previousTag.toLowerCase()) {
    throw new FroedeError(
      "element mismatch - the source file changed underneath, reload the page and retry",
    );
  }
  const piece = source.slice(loc.startOffset, loc.endOffset);
  let lineStart = loc.startOffset;
  while (lineStart > 0 && (source[lineStart - 1] === " " || source[lineStart - 1] === "\t")) lineStart--;
  const alone = lineStart === 0 || source[lineStart - 1] === "\n";
  if (!alone) return source.slice(0, loc.endOffset) + piece + source.slice(loc.endOffset);
  const indent = source.slice(lineStart, loc.startOffset);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  return source.slice(0, loc.endOffset) + eol + indent + piece + source.slice(loc.endOffset);
}
