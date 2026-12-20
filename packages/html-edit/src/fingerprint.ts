import { parse } from "parse5";
import type { Parse5Node } from "./edits.js";
import { summarizePage } from "./summary.js";

// A short summary of "what is on this page": its elements in order and its
// text. The extension computes it from the live page and from the file the
// user chose; when they agree, the file really is the page that is open and
// the element positions the page reports mean the same thing in the file.
// The DOM side lives in the extension (content.ts) and must follow the exact
// same rules as `describePage` below.

const SKIPPED_TEXT = /^(script|style|template)$/;

/** Tag names and text of a parsed page, walked like the DOM would be. */
export function describePage(root: Parse5Node): { tags: string[]; text: string } {
  const tags: string[] = [];
  let text = "";
  const visit = (node: Parse5Node): void => {
    for (const child of node.childNodes ?? []) {
      if (child.nodeName === "#text") {
        if (!SKIPPED_TEXT.test(node.tagName ?? "")) text += child.value ?? "";
      } else if (typeof child.tagName === "string") {
        tags.push(child.tagName);
        visit(child);
      }
    }
  };
  tags.push(root.tagName ?? "html");
  visit(root);
  return { tags, text };
}

export function pageFingerprint(source: string): string {
  const document = parse(source) as unknown as Parse5Node;
  const html = (document.childNodes ?? []).find((n) => n.tagName === "html");
  if (!html) return "";
  const { tags, text } = describePage(html);
  return summarizePage(tags, text);
}
