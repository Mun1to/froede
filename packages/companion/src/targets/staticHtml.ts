import { promises as fs } from "node:fs";
import {
  FroedeError,
  deleteElement,
  duplicateElement,
  editAttr,
  editContent,
  editStyle,
  editText,
  locateNode,
  type ContentTokenLike,
  type Parse5Node,
} from "froede-html-edit";
import { resolveInsideRoot } from "../fsGuard.js";
import { writeTracked } from "../history.js";

// The knowledge of WHAT to change in the HTML lives in froede-html-edit, which
// the extension uses too to edit a loose file. This file only finds the page
// on disk, reads it and writes the result back with an undo step.
export { descendants, elementChildren, textOf, type Parse5Node } from "froede-html-edit";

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

export async function locateStaticElement(
  root: string,
  urlPath: string,
  domPath: number[],
): Promise<LocatedStaticElement> {
  const { absFile, relFile } = await locatePage(root, urlPath);
  const source = await fs.readFile(absFile, "utf8");
  return { absFile, relFile, source, ...locateNode(source, domPath) };
}

/** Reads the page, lets `change` produce the new text, writes it with undo. */
async function rewrite(
  root: string,
  urlPath: string,
  change: (source: string) => string,
): Promise<{ file: string }> {
  const { absFile, relFile } = await locatePage(root, urlPath);
  const source = await fs.readFile(absFile, "utf8");
  await writeTracked(absFile, source, change(source));
  return { file: relFile };
}

interface At {
  root: string;
  urlPath: string;
  domPath: number[];
}

export const applyStaticTextEdit = (o: At & { previousText: string; newText: string }) =>
  rewrite(o.root, o.urlPath, (source) => editText(source, o));

export const applyStaticContentEdit = (
  o: At & { previousText: string; nodeCount: number; tokens: ContentTokenLike[] },
) => rewrite(o.root, o.urlPath, (source) => editContent(source, o));

export const applyStaticStyleEdit = (
  o: At & { previousStyle?: Record<string, string>; style: Record<string, string> },
) => rewrite(o.root, o.urlPath, (source) => editStyle(source, o));

export const applyStaticAttrEdit = (
  o: At & { name: string; previousValue: string; newValue: string },
) => rewrite(o.root, o.urlPath, (source) => editAttr(source, o));

export const applyStaticDelete = (o: At & { previousTag: string }) =>
  rewrite(o.root, o.urlPath, (source) => deleteElement(source, o));

export const applyStaticDuplicate = (o: At & { previousTag: string }) =>
  rewrite(o.root, o.urlPath, (source) => duplicateElement(source, o));
