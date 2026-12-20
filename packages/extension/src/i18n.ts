// The words froede shows. Spanish when the browser is in Spanish, English
// otherwise. English is the key, so a text nobody translated yet still shows.
const froedeI18n = (() => {
  const ES: Record<string, string> = {};

  const spanish = ((): boolean => {
    try {
      const ui = typeof chrome !== "undefined" ? chrome.i18n?.getUILanguage?.() : "";
      return /^es\b/i.test(ui || navigator.language || "");
    } catch {
      return false;
    }
  })();

  function t(text: string, vars?: Record<string, string | number>): string {
    let out = (spanish && ES[text]) || text;
    if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
    return out;
  }

  return { t, spanish, add: (words: Record<string, string>): void => void Object.assign(ES, words) };
})();
