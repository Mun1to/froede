// The part of the page fingerprint that has no dependencies, so the extension
// can use the very same code on the live page (see content.ts) as on the file.

/** FNV-1a: tiny, and all that is needed to tell two pages apart. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

/** Puts the parts together; both sides call this with what they walked. */
export function summarizePage(tags: string[], text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return `${tags.length}.${hash(tags.join(","))}.${flat.length}.${hash(flat)}`;
}

