/** camelCase (wire protocol, JS-style) <-> kebab-case (real CSS) conversions. */
export function camelToKebab(s: string): string {
  return s.startsWith("--") ? s : s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

export function kebabToCamel(s: string): string {
  return s.startsWith("--") ? s : s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Splits CSS declaration text on its real separators. A plain split(";") cuts
 * `url(data:image/png;base64,...)` in half, and the halves would be written
 * back as two broken declarations.
 */
function splitDeclarations(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ";" && depth === 0) {
      parts.push(value.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(value.slice(from));
  return parts;
}

function propertyOf(declaration: string): string {
  const idx = declaration.indexOf(":");
  return idx === -1 ? "" : kebabToCamel(declaration.slice(0, idx).trim());
}

/** Parses a style="..." attribute value into a { camelProp: value } map. */
export function parseStyleAttr(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const decl of splitDeclarations(value)) {
    const prop = propertyOf(decl);
    if (prop) result[prop] = decl.slice(decl.indexOf(":") + 1).trim();
  }
  return result;
}

/**
 * Applies edits to a style="..." value, touching only the declarations that
 * change: everything else (custom properties, fallbacks, the author's own
 * spacing) is carried over verbatim, so the diff shows the edit and nothing
 * else.
 */
export function patchStyleAttr(value: string, edits: Record<string, string>): string {
  const pending = new Map(Object.entries(edits));
  const declarations = splitDeclarations(value).filter((d) => d.trim() !== "");
  // The last one wins in CSS, so that is the one to rewrite.
  for (let i = declarations.length - 1; i >= 0; i--) {
    const decl = declarations[i]!;
    const next = pending.get(propertyOf(decl));
    if (next === undefined) continue;
    pending.delete(propertyOf(decl));
    const head = decl.slice(0, decl.indexOf(":") + 1);
    const gap = decl.slice(head.length).match(/^\s*/)![0];
    declarations[i] = head + gap + next;
  }
  for (const [prop, next] of pending) {
    declarations.push(`${declarations.length > 0 ? " " : ""}${camelToKebab(prop)}: ${next}`);
  }
  return declarations.map((d) => d.trimEnd() + ";").join("");
}
