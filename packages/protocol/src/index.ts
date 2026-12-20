import { z } from "zod";

/**
 * Bump this whenever the wire format changes in an incompatible way.
 * Extension and companion are distributed separately, so both sides
 * check it during the ping handshake and fail loudly on mismatch.
 */
export const PROTOCOL_VERSION = 2;

/**
 * Oldest client this companion still understands. v2 only ADDS messages
 * (slide operations, rich text, page info) and an optional style property, so
 * a v1 extension keeps working against a v2 companion: the pong echoes the
 * version the client speaks instead of failing a pairing that is fine.
 */
export const MIN_PROTOCOL_VERSION = 1;

/** Where an edit should land, resolved by the content script at click time. */
export const EditTarget = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("react"),
    /** Path relative to the project root, forward slashes (from data-froede-loc). */
    file: z.string().min(1).max(500),
    /** 1-based line of the JSX element start (`<`), as reported by @babel/parser. */
    line: z.number().int().min(1),
    /** 0-based column of the JSX element start, as reported by @babel/parser. */
    column: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("static-html"),
    /** location.pathname of the page ("/" resolves to index.html). */
    urlPath: z.string().min(1).max(2000),
    /**
     * Child-element indices from <html> down to the clicked element,
     * using element-only children on both sides (DOM .children / parse5
     * element nodes) so browser and companion walk the same tree shape.
     */
    domPath: z.array(z.number().int().min(0)).max(64),
  }),
]);
export type EditTarget = z.infer<typeof EditTarget>;

export const PingRequest = z.object({
  type: z.literal("ping"),
  requestId: z.string().min(1).max(100),
  protocolVersion: z.number().int(),
});
export type PingRequest = z.infer<typeof PingRequest>;

/**
 * When set, the element is one of several DOM nodes sharing a single JSX
 * template location (rendered by an array .map()), and the user chose to
 * change only THIS occurrence rather than all of them. The index is this
 * occurrence's 0-based position among the shared-location instances (which
 * matches the array's iteration order). The react target then rewrites the
 * touched value as `<loopIndexVar> === onlyInstance ? <new> : <original>`
 * instead of editing the shared template unconditionally - never applicable
 * to the static-html target, where every element already has its own
 * distinct location.
 */
const OnlyInstance = z.number().int().min(0).max(10_000).optional();

export const WriteTextRequest = z.object({
  type: z.literal("write-text"),
  requestId: z.string().min(1).max(100),
  target: EditTarget,
  /**
   * What the content script believes the element's text is right now.
   * The companion verifies it against what it finds at the resolved
   * location before splicing, and aborts on mismatch (the source file
   * changed underneath, or the DOM drifted from the file on disk).
   */
  previousText: z.string().max(50_000),
  newText: z.string().max(50_000),
  onlyInstance: OnlyInstance,
});
export type WriteTextRequest = z.infer<typeof WriteTextRequest>;

/**
 * Allowed style properties for v0.2, each with a strict value format.
 * This is deliberately an allowlist, not free-form CSS: values get spliced
 * straight into source files (a JS string literal for React, a style="..."
 * attribute for HTML), so a tight regex per property is what keeps that
 * splice injection-safe without needing contextual escaping. Keys are
 * always camelCase (JS style) on the wire; the static-html target converts
 * to kebab-case CSS itself.
 */
const PX_OR_PERCENT = /^\d+(\.\d+)?(px|%)$/;
const PX_OR_NONE = /^(none|\d+(\.\d+)?(px|%))$/;
const PX_ONLY = /^\d+(\.\d+)?px$/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const FONT_WEIGHT = /^(normal|bold|[1-9]00)$/;
// Drag-to-move writes a translate() transform. Locked to two (optionally
// negative) px offsets so it splices into a source file as safely as every
// other value here - no arbitrary transform functions get through.
const TRANSLATE = /^translate\(-?\d+(\.\d+)?px,\s*-?\d+(\.\d+)?px\)$/;
// The standalone `translate` property, which is what drag-to-move writes since
// v2: it adds up with whatever `transform` the page already has (an entrance
// animation, a centring `translate(-50%, -50%)`) instead of replacing it.
// Each axis is a px or % length, or `calc(<percent> +/- <px>)`, nothing else.
const TRANSLATE_AXIS =
  "(?:-?\\d+(?:\\.\\d+)?(?:px|%)|calc\\(-?\\d+(?:\\.\\d+)?% [+-] \\d+(?:\\.\\d+)?px\\))";
const TRANSLATE_PROPERTY = new RegExp(`^${TRANSLATE_AXIS} ${TRANSLATE_AXIS}$`);
// `transform`/`translate` do nothing on an inline box, so moving a standalone
// link or badge needs this one display value alongside. No other is accepted.
const DISPLAY = /^inline-block$/;
const TEXT_ALIGN = /^(left|center|right|justify)$/;

export const StyleEdits = z
  .object({
    width: z.string().regex(PX_OR_PERCENT).optional(),
    height: z.string().regex(PX_OR_PERCENT).optional(),
    // Paired with width/height by the content script whenever the element's
    // existing CSS already constrains that dimension (e.g. a class with
    // max-width) - otherwise the inline width/height would be silently
    // capped and dragging would look like it "only works in one direction".
    maxWidth: z.string().regex(PX_OR_NONE).optional(),
    maxHeight: z.string().regex(PX_OR_NONE).optional(),
    minWidth: z.string().regex(PX_OR_NONE).optional(),
    minHeight: z.string().regex(PX_OR_NONE).optional(),
    color: z.string().regex(HEX_COLOR).optional(),
    backgroundColor: z.string().regex(HEX_COLOR).optional(),
    fontSize: z.string().regex(PX_ONLY).optional(),
    fontWeight: z.string().regex(FONT_WEIGHT).optional(),
    padding: z.string().regex(PX_ONLY).optional(),
    margin: z.string().regex(PX_ONLY).optional(),
    transform: z.string().regex(TRANSLATE).optional(),
    translate: z.string().regex(TRANSLATE_PROPERTY).optional(),
    display: z.string().regex(DISPLAY).optional(),
    textAlign: z.string().regex(TEXT_ALIGN).optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, "at least one style property required");
export type StyleEdits = z.infer<typeof StyleEdits>;

export const WriteStyleRequest = z.object({
  type: z.literal("write-style"),
  requestId: z.string().min(1).max(100),
  target: EditTarget,
  /**
   * What the client believes each edited property is currently set to
   * inline right now (omit a key, or use "", when it believes the
   * property is not set yet). Same drift-guard as previousText, checked
   * per key before any write happens.
   */
  previousStyle: z.record(z.string(), z.string()).optional(),
  style: StyleEdits,
  onlyInstance: OnlyInstance,
});
export type WriteStyleRequest = z.infer<typeof WriteStyleRequest>;

/**
 * Editable attributes, an allowlist just like StyleEdits. Values are
 * free text (they get entity-escaped before splicing), but URL-bearing
 * attributes reject script-ish schemes: the user is editing their own
 * site, but froede must never be the vehicle that writes an XSS vector
 * into a source file.
 */
export const ATTR_NAMES = ["alt", "href", "placeholder", "src", "title"] as const;
export const AttrName = z.enum(ATTR_NAMES);
export type AttrName = z.infer<typeof AttrName>;

const FORBIDDEN_URL_SCHEME = /^\s*(javascript|vbscript|data)\s*:/i;

// Plain object (no .refine) because zod's discriminatedUnion only accepts
// bare ZodObjects; the scheme check lives on ClientMessage below.
export const WriteAttrRequest = z.object({
  type: z.literal("write-attr"),
  requestId: z.string().min(1).max(100),
  target: EditTarget,
  name: AttrName,
  /** Current value as the client sees it ("" when the attribute is absent). */
  previousValue: z.string().max(10_000),
  newValue: z.string().max(10_000),
  onlyInstance: OnlyInstance,
});
export type WriteAttrRequest = z.infer<typeof WriteAttrRequest>;

export const DeleteElementRequest = z.object({
  type: z.literal("delete-element"),
  requestId: z.string().min(1).max(100),
  target: EditTarget,
  /**
   * Tag name (lowercase) the content script believes the element has. A cheap
   * drift guard on top of the resolved location: deleting is destructive, so
   * the companion bails if the file no longer has that kind of element there.
   */
  previousTag: z.string().min(1).max(64),
});
export type DeleteElementRequest = z.infer<typeof DeleteElementRequest>;

/**
 * Puts a copy of an element right after it (static pages only: in a React
 * file the same line may render many elements, and copying it is a refactor).
 */
export const DuplicateElementRequest = z.object({
  type: z.literal("duplicate-element"),
  requestId: z.string().min(1).max(100),
  target: EditTarget,
  /** Same drift guard as delete: the tag the client believes is there. */
  previousTag: z.string().min(1).max(64),
});
export type DuplicateElementRequest = z.infer<typeof DuplicateElementRequest>;

/**
 * Text with inline elements inside (`Ship it <b>today</b>, not later`). The
 * client describes the edited content as a flat run of tokens that refer to
 * the ORIGINAL nodes by position, never as markup: the companion copies every
 * tag verbatim from the source file, so this message can move, keep or drop
 * existing inline elements but cannot introduce one.
 *
 * Nodes are the element's descendant elements and comments, in document
 * order; texts are its descendant text nodes, also in document order.
 */
export const ContentToken = z.union([
  z
    .object({
      text: z.string().max(50_000),
      /** Set when this text node was left alone: its source bytes are reused. */
      keep: z.number().int().min(0).max(2_000).optional(),
    })
    .strict(),
  z.object({ open: z.number().int().min(0).max(2_000) }).strict(),
  z.object({ close: z.number().int().min(0).max(2_000) }).strict(),
]);
export type ContentToken = z.infer<typeof ContentToken>;

export const WriteContentRequest = z.object({
  type: z.literal("write-content"),
  requestId: z.string().min(1).max(100),
  target: EditTarget,
  /** Whole text of the element before the edit: same drift guard as write-text. */
  previousText: z.string().max(50_000),
  /** How many descendant elements and comments the client saw. */
  nodeCount: z.number().int().min(0).max(2_000),
  tokens: z.array(ContentToken).min(1).max(5_000),
});
export type WriteContentRequest = z.infer<typeof WriteContentRequest>;

/**
 * Reorder, duplicate or delete one slide of a static HTML deck. Slides are
 * sibling elements, so they are addressed as positions inside their common
 * parent.
 */
export const SlideOpRequest = z.object({
  type: z.literal("slide-op"),
  requestId: z.string().min(1).max(100),
  op: z.enum(["move", "duplicate", "delete"]),
  /** location.pathname of the deck. */
  urlPath: z.string().min(1).max(2000),
  /** Path from <html> to the element that holds every slide. */
  containerPath: z.array(z.number().int().min(0)).max(64),
  /** Child-element index of every slide inside that container, in order. */
  slides: z.array(z.number().int().min(0)).min(1).max(1_000),
  /** Which of them this is about (position in `slides`, not a child index). */
  index: z.number().int().min(0),
  /** Where it should end up (position in `slides`). Only for "move". */
  to: z.number().int().min(0).optional(),
  /**
   * Class that shows a slide (`active`, `on`, ...). Many decks hard-code it on
   * the first one and then count from 0, so it has to stay on whichever slide
   * comes first or the deck would open on two slides at once.
   */
  activeClass: z.string().regex(/^[\w-]{1,100}$/).optional(),
  /**
   * What the client believes that slide is. Positions are all a page rebuilt
   * behind the tab's back would share with the one on screen, so without this
   * a stale tab could delete a different slide than the one it shows.
   */
  expect: z.object({
    tag: z.string().min(1).max(64),
    id: z.string().max(500),
    heading: z.string().max(2_000),
  }),
});
export type SlideOpRequest = z.infer<typeof SlideOpRequest>;

/** Asks what is known about the file behind a page, before editing it. */
export const PageInfoRequest = z.object({
  type: z.literal("page-info"),
  requestId: z.string().min(1).max(100),
  urlPath: z.string().min(1).max(2000),
});
export type PageInfoRequest = z.infer<typeof PageInfoRequest>;

/**
 * Undo/redo of froede's own edits. The stack lives in the companion, the only
 * piece that writes files, so reverting restores the exact previous bytes
 * instead of a reconstruction. One entry is one user action.
 */
export const UndoRequest = z.object({
  type: z.literal("undo"),
  requestId: z.string().min(1).max(100),
});
export type UndoRequest = z.infer<typeof UndoRequest>;

export const RedoRequest = z.object({
  type: z.literal("redo"),
  requestId: z.string().min(1).max(100),
});
export type RedoRequest = z.infer<typeof RedoRequest>;

export const ClientMessage = z
  .discriminatedUnion("type", [
    PingRequest,
    WriteTextRequest,
    WriteStyleRequest,
    WriteAttrRequest,
    DeleteElementRequest,
    DuplicateElementRequest,
    WriteContentRequest,
    SlideOpRequest,
    PageInfoRequest,
    UndoRequest,
    RedoRequest,
  ])
  .superRefine((msg, ctx) => {
    if (
      msg.type === "write-attr" &&
      (msg.name === "href" || msg.name === "src") &&
      FORBIDDEN_URL_SCHEME.test(msg.newValue)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "script-scheme URLs are not allowed in href/src",
      });
    }
  });
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Companion -> extension responses (not validated client-side, plain types). */
export interface PongResponse {
  type: "pong";
  requestId: string;
  protocolVersion: number;
  companionVersion: string;
  /** Absolute project root the companion is confined to. */
  root: string;
}

export interface WriteResultResponse {
  type: "write-result";
  requestId: string;
  ok: boolean;
  /** Relative path of the file that was written (when ok). */
  file?: string;
  /** Source files of a generated page where the same edit was also saved. */
  alsoSaved?: string[];
  /**
   * The script that generates `file`, when the edit could NOT be saved at its
   * source too: the next run of that script will overwrite it.
   */
  overwrittenBy?: string;
  error?: string;
  /** Steps available in each direction, so the overlay can show them. */
  undoDepth?: number;
  redoDepth?: number;
}

export interface PageInfoResponse {
  type: "page-info";
  requestId: string;
  ok: boolean;
  error?: string;
  /** Relative path of the file behind the page. */
  file?: string;
  /** Name of the script or tool that writes this file, when there is one. */
  generatedBy?: string;
  /** True when that script was found, so edits can be saved at the source. */
  sourceReachable?: boolean;
  /**
   * When the script sits just outside the project root: the folder to start
   * froede in to reach it (its name, never a full path), and its --site.
   */
  startIn?: string;
  site?: string;
  undoDepth?: number;
  redoDepth?: number;
}

export type ServerMessage = PongResponse | WriteResultResponse | PageInfoResponse;
