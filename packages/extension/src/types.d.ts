/**
 * Ambient types shared by the extension scripts. These MIRROR the wire
 * contract defined in packages/protocol (the source of truth) - keep them
 * in sync by hand. The extension scripts are compiled as plain classic
 * scripts (no runtime imports) so they can run untouched as MV3 content
 * scripts and service worker without a bundler.
 */

type FroedeEditTarget =
  | { kind: "react"; file: string; line: number; column: number }
  | { kind: "static-html"; urlPath: string; domPath: number[] };

/** Mirrors packages/protocol StyleEdits - keep the key set in sync by hand. */
type FroedeStyleEdits = Partial<{
  width: string;
  height: string;
  color: string;
  backgroundColor: string;
  fontSize: string;
  fontWeight: string;
  padding: string;
  margin: string;
  maxWidth: string;
  maxHeight: string;
  minWidth: string;
  minHeight: string;
  transform: string;
  translate: string;
  display: string;
  textAlign: string;
}>;

/** Mirrors packages/protocol ContentToken - keep in sync by hand. */
type FroedeContentToken =
  | { text: string; keep?: number }
  | { open: number }
  | { close: number };

/** Mirrors packages/protocol SlideOpRequest - keep in sync by hand. */
interface FroedeSlideOp {
  op: "move" | "duplicate" | "delete";
  urlPath: string;
  containerPath: number[];
  slides: number[];
  index: number;
  to?: number;
  activeClass?: string;
  expect: { tag: string; id: string; heading: string };
}

/** Mirrors packages/protocol ATTR_NAMES - keep in sync by hand. */
type FroedeAttrName = "alt" | "href" | "placeholder" | "src" | "title";

/** content/popup -> background */
type FroedeRuntimeMessage =
  | {
      kind: "froede-write";
      target: FroedeEditTarget;
      previousText: string;
      newText: string;
      /** Set to isolate the edit to one .map() instance - see protocol's OnlyInstance. */
      onlyInstance?: number;
    }
  | {
      kind: "froede-write-style";
      target: FroedeEditTarget;
      previousStyle: FroedeStyleEdits;
      style: FroedeStyleEdits;
      onlyInstance?: number;
    }
  | {
      kind: "froede-write-attr";
      target: FroedeEditTarget;
      name: FroedeAttrName;
      previousValue: string;
      newValue: string;
      onlyInstance?: number;
    }
  | {
      kind: "froede-delete";
      target: FroedeEditTarget;
      previousTag: string;
    }
  | {
      kind: "froede-duplicate";
      target: FroedeEditTarget;
      previousTag: string;
    }
  | {
      kind: "froede-write-content";
      target: FroedeEditTarget;
      previousText: string;
      nodeCount: number;
      tokens: FroedeContentToken[];
    }
  | { kind: "froede-slide-op"; slide: FroedeSlideOp }
  | { kind: "froede-page-info"; urlPath: string; fingerprint?: string }
  /** content/popup -> background: open the window where the user picks the file (loose files only). */
  | { kind: "froede-open-picker"; url?: string; tabId?: number }
  /** files.html -> background: a file was chosen or allowed for this page. */
  | { kind: "froede-file-chosen"; tabId: number }
  | { kind: "froede-undo" }
  | { kind: "froede-redo" }
  | { kind: "froede-test" }
  | { kind: "froede-toggle-tab" }
  | { kind: "froede-tab-state" };

/** background -> content */
type FroedeContentMessage =
  | { kind: "froede-toggle" }
  /** Read edit mode without flipping it, so the popup can open in sync. */
  | { kind: "froede-state" }
  /** A file was just chosen or allowed: check this page against it again. */
  | { kind: "froede-resync" };

interface FroedeWriteResponse {
  ok: boolean;
  file?: string;
  error?: string;
  /** Ready-to-paste command that would fix the error, when one exists. */
  fix?: string;
  /** Source files of a generated page where the edit was saved as well. */
  alsoSaved?: string[];
  /** Script that will overwrite the edit the next time it runs. */
  overwrittenBy?: string;
  /** Steps available in each direction, for the overlay's history badge. */
  undoDepth?: number;
  redoDepth?: number;
  /** Loose files only: what the user has to do before anything can be saved. */
  needsFile?: boolean;
  needsPermission?: boolean;
  wrongFile?: boolean;
  /** The file changed outside froede: nothing was written. */
  changed?: boolean;
}

interface FroedeTestResponse {
  ok: boolean;
  root?: string;
  companionVersion?: string;
  error?: string;
  fix?: string;
}

interface FroedePageInfo {
  ok: boolean;
  error?: string;
  file?: string;
  generatedBy?: string;
  sourceReachable?: boolean;
  startIn?: string;
  site?: string;
  undoDepth?: number;
  redoDepth?: number;
  /** "file" when the page is a loose file saved through the browser. */
  mode?: "file";
  needsFile?: boolean;
  needsPermission?: boolean;
  wrongFile?: boolean;
  changed?: boolean;
}

/** Defined by dist/fingerprint.js, bundled from froede-html-edit/summary. */
declare const froedeFingerprint: { summarize(tags: string[], text: string): string };
