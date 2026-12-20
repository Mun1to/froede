// The words froede shows. Spanish when the browser is in Spanish, English
// otherwise. English is the key, so a text nobody translated yet still shows.
const froedeI18n = (() => {
  const ES: Record<string, string> = {};

  const spanish = ((): boolean => {
    // The browser's own language, or the first language it asks sites for.
    const wants = (language: string | undefined): boolean => /^es(\b|-)/i.test(language ?? "");
    try {
      const ui = typeof chrome !== "undefined" ? chrome.i18n?.getUILanguage?.() : "";
      return wants(ui) || wants(navigator.language);
    } catch {
      return wants(navigator.language);
    }
  })();

  function t(text: string, vars?: Record<string, string | number>): string {
    let out = (spanish && ES[text]) || text;
    if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
    return out;
  }

  return { t, spanish, add: (words: Record<string, string>): void => void Object.assign(ES, words) };
})();
