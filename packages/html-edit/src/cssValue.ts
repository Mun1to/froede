function hexToRgb(hex: string): string {
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
  const n = (i: number): number => parseInt(full.slice(i, i + 2), 16);
  const rgb = `${n(0)},${n(2)},${n(4)}`;
  return full.length === 8
    ? `rgba(${rgb},${Math.round((n(6) / 255) * 1000) / 1000})`
    : `rgb(${rgb})`;
}

function canonical(key: string, value: string): string {
  let v = value
    .trim()
    .toLowerCase()
    .replace(/#([0-9a-f]{3,8})\b/g, (_whole, hex: string) => hexToRgb(hex))
    .replace(/\s+/g, " ")
    .replace(/\s*([,()])\s*/g, "$1")
    .replace(/(^|[\s,(+-])\.(\d)/g, "$10.$2")
    .replace(/(\.\d*?)0+(?=[a-z%]|[\s,)]|$)/g, "$1")
    .replace(/\.(?=[a-z%]|[\s,)]|$)/g, "")
    .replace(/(^|[\s,(])0(?:px|em|rem)(?=[\s,)]|$)/g, "$10");
  // The browser drops a second axis of zero: `10px 0px` reads back as `10px`.
  if (key === "translate" && v !== "" && v !== "none") v = v.replace(/ 0$/, "");
  return v;
}

/**
 * Whether two spellings are the same CSS value. The client can only report
 * what the browser hands back, and the browser rewrites what it parses
 * (`#f00` becomes `rgb(255, 0, 0)`), so comparing raw strings refused a second
 * colour change on the very element froede had just coloured.
 */
export function sameCssValue(key: string, a: string, b: string): boolean {
  return a === b || canonical(key, a) === canonical(key, b);
}
