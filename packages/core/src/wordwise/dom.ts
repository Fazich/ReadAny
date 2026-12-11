import {
  type WordWiseCustomWord,
  type WordWiseDictionary,
  type WordWiseLevel,
  type WordWiseOccurrence,
  type WordWiseTap,
  lookupWordWise,
  lookupWordWiseCustom,
} from "./dictionary";

const STYLE_ID = "readany-wordwise-style";
const OVERLAY_STYLE_ID = "readany-wordwise-overlay-style";
const BLOCK =
  "p, li, dd, dt, blockquote, div, section, article, main, h1, h2, h3, h4, h5, h6, figcaption, td, th, body";
const IGNORE =
  "rt, rp, script, style, pre, code, kbd, samp, svg, math, textarea, .readany-translation, [hidden]";
const INTERACTIVE = "a[href], button, input, select, textarea";
const WORDS = /[\p{Script=Latin}\p{M}]+(?:['’‘\u00ad][\p{Script=Latin}\p{M}]+)*/gu;
const HYPHENATED_WORDS =
  /[\p{Script=Latin}\p{M}]+(?:['’‘\u00ad‐‑﹣－-][\p{Script=Latin}\p{M}]+)*/gu;
const HYPHEN = /[‐‑﹣－-]/u;
const XHTML = "http://www.w3.org/1999/xhtml";
const GLOSS_SCALE = 0.52;
const GLOSS_LINE_HEIGHT = 1.05;
const VIEWPORT_STEP = 4;
export const WORDWISE_GLOSS_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';

type TapMetadata = Pick<WordWiseTap, "level" | "phonetic" | "detail" | "isCustom">;
interface WordWiseDocOccurrence extends WordWiseOccurrence, TapMetadata {
  aiGloss?: string;
  textNode: Text;
  startOffset: number;
  endOffset: number;
  block: Element;
}
interface WordWiseHitTarget {
  occ: WordWiseDocOccurrence;
  wordRects: DOMRect[];
  glossRect: DOMRect;
  isLinked: boolean;
}
interface RenderedItem {
  item: HTMLElement;
  gloss: HTMLElement;
  caret: HTMLElement;
  placement?: PlacedItem;
}
interface WordWiseDocState {
  occurrences: Map<string, WordWiseDocOccurrence>;
  byBlock: Map<Element, WordWiseDocOccurrence[]>;
  overlay: HTMLElement;
  renderedItems: Map<string, RenderedItem>;
  hitTargets: WordWiseHitTarget[];
  lastLayoutKey: string;
  renderedWindow?: DOMRect;
  glossVersion: number;
  rescanArgs: Parameters<typeof scanWordWise>;
  onRescan?: (occurrences: WordWiseOccurrence[]) => void;
  visibleOccurrences: WordWiseDocOccurrence[];
  cleanup: () => void;
}
type MeasureGloss = (text: string, fontSize: number) => number;
interface LayoutOptions {
  measureText?: MeasureGloss;
  refillBuffer?: boolean;
}
const states = new WeakMap<Document, WordWiseDocState>();
const scheduled = new WeakMap<Document, { frame: number; refillBuffer?: boolean }>();

const styles = `
:root[data-readany-wordwise="on"]:not(.vrtl):not(.vltr) body {
  line-height: max(2.55, var(--ww-reader-line-height, 2.55)) !important;
}
:root[data-readany-wordwise="on"]:not(.vrtl):not(.vltr):not([data-ww-column-layout]) body { padding-top: 1em !important; }
:root[data-ww-column-layout]:not(.vrtl):not(.vltr) { padding-top: max(.55em, var(--page-margin-top, 0px)) !important; }
:root[data-readany-wordwise="on"]:not(.vrtl):not(.vltr) body :is(p, div, section, article, main, blockquote, dd, dt, li, span, h1, h2, h3, h4, h5, h6, figcaption, td, th):not(rt):not(rt *) {
  line-height: max(2.55, var(--ww-reader-line-height, 2.55)) !important;
}
:root[data-ww-hover] body { cursor: pointer; }
`;

const overlayStyles = `
.readany-wordwise-layer {
  position: absolute; inset: 0; pointer-events: none; user-select: none;
  -webkit-user-select: none; overflow: hidden; contain: layout style; z-index: 1;
}
.readany-wordwise-item { position: absolute; }
.readany-wordwise-gloss {
  position: absolute; white-space: nowrap; font: 400 ${GLOSS_SCALE}em/${GLOSS_LINE_HEIGHT} ${WORDWISE_GLOSS_FONT_FAMILY};
  letter-spacing: normal; text-transform: none; opacity: .78;
}
.readany-wordwise-caret { position: absolute; height: 1px; opacity: .36;
  background:
    linear-gradient(currentColor, currentColor) left center / calc(50% - 3px) 1px no-repeat,
    linear-gradient(currentColor, currentColor) right center / calc(50% - 3px) 1px no-repeat;
}
.readany-wordwise-caret::after {
  content: ""; position: absolute; top: -2px; left: calc(50% - 2.5px);
  width: 5px; height: 5px; box-sizing: border-box;
  border-top: 1px solid currentColor; border-left: 1px solid currentColor;
  transform: rotate(45deg);
}
`;

function isVertical(doc: Document) {
  if (doc.documentElement.matches(".vrtl, .vltr")) return true;
  const win = doc.defaultView;
  if (!win || !doc.body) return false;
  const bodyMode = win.getComputedStyle(doc.body).writingMode;
  if (/^vertical-/.test(bodyMode)) return true;
  if (bodyMode && bodyMode !== "horizontal-tb") return false;
  const first = doc.body.querySelector(":scope > :not([cfi-inert])");
  return !!first && /^vertical-/.test(win.getComputedStyle(first).writingMode);
}

function enableWordWiseStyle(doc: Document, lineHeight?: number) {
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElementNS(XHTML, "style");
    style.id = STYLE_ID;
    style.textContent = styles;
    (doc.head ?? doc.documentElement).append(style);
  }
  doc.documentElement.setAttribute("data-readany-wordwise", "on");
  syncWordWiseStyle(doc, lineHeight);
}

export function prepareWordWiseStyle(doc: Document, lineHeight?: number) {
  if (doc.body && /[A-Za-z]{2,}/.test(doc.body.textContent ?? "") && !isVertical(doc))
    enableWordWiseStyle(doc, lineHeight);
}

function syncColumnStyle(doc: Document) {
  // Foliate sets the inline width before expanding the frame. Use it during
  // style updates, and use computed column geometry in the layout pass.
  const root = doc.documentElement;
  const configured = root.style.getPropertyValue("column-width");
  if (configured) root.toggleAttribute("data-ww-column-layout", configured !== "auto");
}

export function syncWordWiseStyle(doc: Document, lineHeight?: number) {
  const style = doc.getElementById(STYLE_ID);
  if (!style) return;
  const override = doc.getElementById("readany-reader-override-style");
  if (override && !(override.compareDocumentPosition(style) & 4)) {
    override.parentNode?.appendChild(style);
  }
  if (lineHeight && Number.isFinite(lineHeight)) {
    const css = `${styles}\nhtml[data-readany-wordwise="on"] { --ww-reader-line-height: ${lineHeight}; }`;
    if (style.textContent !== css) style.textContent = css;
  }
  syncColumnStyle(doc);
  invalidateWordWiseLayout(doc);
}

function scanWordWise(
  doc: Document,
  dictionary: WordWiseDictionary,
  level: WordWiseLevel,
  knownWords: Set<string>,
  customWords?: Record<string, WordWiseCustomWord>,
) {
  const occurrences = new Map<string, WordWiseDocOccurrence>();
  const byBlock = new Map<Element, WordWiseDocOccurrence[]>();
  const customKeys = Object.keys(customWords ?? {});
  const activeCustomWords = customKeys.length ? customWords : undefined;
  const wordPattern = customKeys.some((key) => key.includes("-")) ? HYPHENATED_WORDS : WORDS;
  const blocks = new Map<Element, Text[]>();
  const walker = doc.createTreeWalker(doc.body, 4);
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    if (next.parentElement?.closest(IGNORE)) continue;
    const block = next.parentElement?.closest(BLOCK);
    if (!block) continue;
    const nodes = blocks.get(block) ?? [];
    nodes.push(next as Text);
    blocks.set(block, nodes);
  }
  for (const [block, nodes] of blocks) {
    const blockOccurrences: WordWiseDocOccurrence[] = [];
    const source = nodes.map((node) => node.data).join("");
    const allCapsHeading =
      /^H[1-6]$/i.test(block.tagName) && /\p{Lu}/u.test(source) && !/\p{Ll}/u.test(source);
    const sentences = Array.from(source.matchAll(/[^.!?]+(?:[.!?]+|$)/g));
    let sentenceIndex = 0;
    let offset = 0;
    for (const node of nodes) {
      // Retain ruby base text in the sentence so Latin text on either side
      // keeps its original word boundaries. Ruby text already has a reading.
      if (node.parentElement?.closest("ruby")) {
        offset += node.length;
        continue;
      }
      const annotate = (word: string, at: number) => {
        const absolute = offset + at;
        const end = absolute + word.length;
        if (
          /[\p{Script=Latin}\p{M}]$/u.test(source.slice(Math.max(0, absolute - 2), absolute)) ||
          /^[\p{Script=Latin}\p{M}]/u.test(source.slice(end, end + 2))
        )
          return false;
        while (
          sentenceIndex + 1 < sentences.length &&
          (sentences[sentenceIndex + 1].index ?? 0) <= absolute
        )
          sentenceIndex++;
        const sentence = sentences[sentenceIndex];
        const custom =
          activeCustomWords && lookupWordWiseCustom(dictionary, word, activeCustomWords);
        if (!custom && HYPHEN.test(word)) return false;
        let found: { lemma: string; gloss: string } & TapMetadata;
        if (custom) {
          found = custom;
        } else {
          const offline = lookupWordWise(dictionary, word);
          if (!offline || offline.entry[1] > level || knownWords.has(offline.lemma)) return false;
          if (
            !allCapsHeading &&
            /^\p{Lu}\p{M}*\p{Ll}/u.test(word) &&
            /\p{Script=Latin}/u.test(source.slice(sentence?.index ?? 0, absolute))
          )
            return false;
          const [gloss, entryLevel, phonetic, detail] = offline.entry;
          found = { lemma: offline.lemma, gloss, level: entryLevel, phonetic, detail };
        }
        const id = String(occurrences.size);
        const occurrence: WordWiseDocOccurrence = {
          ...found,
          id,
          word,
          sentence: (sentence?.[0] ?? source).trim(),
          ...(custom && { isCustom: true }),
          textNode: node,
          startOffset: at,
          endOffset: at + word.length,
          block,
        };
        occurrences.set(id, occurrence);
        blockOccurrences.push(occurrence);
        return true;
      };
      for (const match of node.data.matchAll(wordPattern)) {
        const [word] = match;
        const at = match.index ?? 0;
        if (!annotate(word, at) && HYPHEN.test(word)) {
          for (const part of word.matchAll(WORDS)) annotate(part[0], at + (part.index ?? 0));
        }
      }
      offset += node.data.length;
    }
    if (blockOccurrences.length) byBlock.set(block, blockOccurrences);
  }
  return { occurrences, byBlock };
}

function mountOverlay(doc: Document) {
  const host = doc.defaultView?.frameElement?.parentElement ?? doc.documentElement;
  const owner = host.ownerDocument;
  const styleRoot = host.getRootNode() as Document | ShadowRoot;
  if (!styleRoot.getElementById(OVERLAY_STYLE_ID)) {
    const style = owner.createElementNS(XHTML, "style");
    style.id = OVERLAY_STYLE_ID;
    style.textContent = overlayStyles;
    (styleRoot === owner ? (owner.head ?? owner.documentElement) : styleRoot).appendChild(style);
  }
  const overlay = owner.createElementNS(XHTML, "div");
  overlay.className = "readany-wordwise-layer";
  overlay.setAttribute("aria-hidden", "true");
  host.append(overlay);
  return overlay;
}

export function injectWordWise(
  doc: Document,
  dictionary: WordWiseDictionary,
  level: WordWiseLevel,
  knownWords: Iterable<string>,
  lineHeight?: number,
  customWords?: Record<string, WordWiseCustomWord>,
  onRescan?: WordWiseDocState["onRescan"],
): WordWiseOccurrence[] {
  if (!doc.body || isVertical(doc)) {
    removeWordWise(doc);
    return [];
  }
  const rescanArgs = [doc, dictionary, level, new Set(knownWords), customWords] as const;
  const { occurrences, byBlock } = scanWordWise(...rescanArgs);
  if (!occurrences.size) {
    removeWordWise(doc);
    return [];
  }
  disposeOverlay(doc);
  const overlay = mountOverlay(doc);
  const win = doc.defaultView;
  const host = win?.frameElement?.parentElement;
  const container = host?.parentElement;
  const renderer = (container?.getRootNode() as ShadowRoot | undefined)?.host;
  const layout = () => {
    if (host && container && renderer?.getAttribute("flow") === "scrolled") {
      const hostSize = host.offsetHeight;
      const viewport = container.clientHeight;
      if (hostSize > 0 && viewport > 0) {
        const offset =
          host.offsetParent === container ? host.offsetTop : host.offsetTop - container.offsetTop;
        const scroll = container.scrollTop;
        if (offset + hostSize < scroll - 2 * viewport || offset > scroll + 3 * viewport) return;
      }
    }
    scheduleWordWiseLayout(doc);
  };
  const invalidate = () => invalidateWordWiseLayout(doc);
  const onResourceLoad = (event: Event) => {
    if ((event.target as Node | null)?.nodeType === 1) invalidate();
  };
  const root = doc.documentElement;
  root.removeAttribute("data-ww-ready");
  let hoverFrame: number | undefined;
  let hoverEvent: PointerEvent;
  const pointermove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || !win?.requestAnimationFrame) return;
    hoverEvent = event;
    hoverFrame ??= win.requestAnimationFrame(() => {
      hoverFrame = undefined;
      const { clientX: x, clientY: y, target } = hoverEvent;
      root.toggleAttribute("data-ww-hover", !!hitTestWordWise(doc, { x, y }, target));
    });
  };
  const clearHover = () => {
    if (hoverFrame !== undefined) win?.cancelAnimationFrame(hoverFrame);
    hoverFrame = undefined;
    root.removeAttribute("data-ww-hover");
  };
  win?.addEventListener("resize", invalidate);
  doc.fonts?.addEventListener("loadingdone", invalidate);
  doc.addEventListener("load", onResourceLoad, true);
  container?.addEventListener("scroll", layout, { passive: true });
  doc.addEventListener("pointermove", pointermove, { passive: true });
  root.addEventListener("pointerleave", clearHover);
  states.set(doc, {
    occurrences,
    byBlock,
    overlay,
    renderedItems: new Map(),
    hitTargets: [],
    visibleOccurrences: [],
    lastLayoutKey: "",
    glossVersion: 0,
    rescanArgs: [...rescanArgs],
    onRescan,
    cleanup: () => {
      win?.removeEventListener("resize", invalidate);
      doc.fonts?.removeEventListener("loadingdone", invalidate);
      doc.removeEventListener("load", onResourceLoad, true);
      container?.removeEventListener("scroll", layout);
      doc.removeEventListener("pointermove", pointermove);
      root.removeEventListener("pointerleave", clearHover);
      clearHover();
      overlay.remove();
    },
  });
  enableWordWiseStyle(doc, lineHeight);
  return Array.from(occurrences.values(), ({ id, word, lemma, gloss, sentence, isCustom }) => ({
    id,
    word,
    lemma,
    gloss,
    sentence,
    ...(isCustom && { isCustom }),
  }));
}

function disposeOverlay(doc: Document) {
  const pending = scheduled.get(doc);
  if (pending) doc.defaultView?.cancelAnimationFrame(pending.frame);
  scheduled.delete(doc);
  states.get(doc)?.cleanup();
  states.delete(doc);
}

export function removeWordWise(doc: Document) {
  disposeOverlay(doc);
  const root = doc.documentElement;
  root.removeAttribute("data-readany-wordwise");
  root.removeAttribute("data-ww-column-layout");
  root.removeAttribute("data-ww-ready");
  doc.getElementById(STYLE_ID)?.remove();
}

export function hideWordWiseLemma(doc: Document, lemma: string) {
  const state = states.get(doc);
  if (!state) return;
  state.rescanArgs[3].add(lemma);
  for (const [id, occ] of state.occurrences) {
    if (occ.lemma !== lemma) continue;
    state.occurrences.delete(id);
    state.renderedItems.get(id)?.item.remove();
    state.renderedItems.delete(id);
  }
  if (!state.occurrences.size) {
    removeWordWise(doc);
    return;
  }
  for (const [block, occurrences] of state.byBlock) {
    const remaining = occurrences.filter((occ) => occ.lemma !== lemma);
    if (remaining.length) state.byBlock.set(block, remaining);
    else state.byBlock.delete(block);
  }
  state.hitTargets = state.hitTargets.filter(({ occ }) => occ.lemma !== lemma);
  state.glossVersion++;
  invalidateWordWiseLayout(doc);
}

export function updateWordWiseGlosses(doc: Document, glosses: Record<string, string>) {
  const state = states.get(doc);
  if (!state) return;
  for (const [id, gloss] of Object.entries(glosses)) {
    const occ = state.occurrences.get(id);
    if (occ && !occ.isCustom) occ.aiGloss = gloss || undefined;
  }
  state.glossVersion++;
  invalidateWordWiseLayout(doc);
}

export function invalidateWordWiseLayout(doc: Document) {
  const state = states.get(doc);
  if (!state) return;
  state.lastLayoutKey = "";
  state.renderedWindow = undefined;
  scheduleWordWiseLayout(doc);
}

export function scheduleWordWiseLayout(
  doc: Document,
  options?: Pick<LayoutOptions, "refillBuffer">,
) {
  const win = doc.defaultView;
  if (!win?.requestAnimationFrame || !states.has(doc)) return;
  const pending = scheduled.get(doc);
  if (pending) {
    if (options?.refillBuffer) pending.refillBuffer = true;
    return;
  }
  const request = {
    refillBuffer: options?.refillBuffer,
    frame: win.requestAnimationFrame(() => {
      scheduled.delete(doc);
      layoutWordWiseGlosses(doc, request);
    }),
  };
  scheduled.set(doc, request);
}

interface Point {
  x: number;
  y: number;
}
function contains(rect: DOMRect, { x, y }: Point, dx = 0, dy = 0) {
  return x >= rect.left - dx && x <= rect.right + dx && y >= rect.top - dy && y <= rect.bottom + dy;
}

export function hitTestWordWise(doc: Document, point: Point, target?: EventTarget | null) {
  const hits = states.get(doc)?.hitTargets;
  if (!hits?.length) return;
  const makeTap = ({ occ, wordRects }: WordWiseHitTarget, anchor = wordRects[0]): WordWiseTap => {
    const { word, lemma, gloss, sentence, aiGloss, level, phonetic, detail, isCustom } = occ;
    const { x, y, width, height } = anchor;
    return {
      word,
      lemma,
      gloss,
      sentence,
      aiGloss,
      level,
      phonetic,
      detail,
      ...(isCustom && { isCustom }),
      rect: { x, y, width, height },
    };
  };
  for (const hit of hits) {
    if (contains(hit.glossRect, point, 3, 4))
      return { hitArea: "gloss" as const, tap: makeTap(hit) };
  }
  const node = target as Node | null | undefined;
  const element = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
  if (element?.closest(INTERACTIVE)) return;
  for (const hit of hits) {
    if (hit.isLinked) continue;
    const rect = hit.wordRects.find((fragment) => contains(fragment, point));
    if (rect) return { hitArea: "word" as const, tap: makeTap(hit, rect) };
  }
}

export function getWordWiseTap(
  doc: Document,
  target: EventTarget | null,
  _dictionary: WordWiseDictionary,
  point?: Point,
): WordWiseTap | undefined {
  return point && hitTestWordWise(doc, point, target)?.tap;
}

function intersects(a: DOMRect, b: DOMRect) {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

function getViewport(win: Window) {
  const frame = win.frameElement;
  const host = frame?.parentElement;
  const container = host?.parentElement;
  const frameRect =
    frame?.getBoundingClientRect() ?? new DOMRect(0, 0, win.innerWidth, win.innerHeight);
  if (!frameRect.width || !frameRect.height) return;
  const viewport = container?.getBoundingClientRect() ?? frameRect;
  const scrolled =
    (container?.getRootNode() as ShadowRoot | undefined)?.host?.getAttribute("flow") === "scrolled";
  const marginX = scrolled ? 0 : viewport.width;
  const marginY = scrolled ? viewport.height : 0;
  const buffer = new DOMRect(
    viewport.left - marginX,
    viewport.top - marginY,
    viewport.width + 2 * marginX,
    viewport.height + 2 * marginY,
  );
  if (!intersects(frameRect, buffer)) return;
  const localRect = (rect: DOMRect, quantize = false) => {
    const edge = (offset: number, limit: number, round: (value: number) => number) =>
      Math.max(
        0,
        Math.min(limit, quantize ? round(offset / VIEWPORT_STEP) * VIEWPORT_STEP : offset),
      );
    const left = edge(rect.left - frameRect.left, frameRect.width, Math.floor);
    const top = edge(rect.top - frameRect.top, frameRect.height, Math.floor);
    const right = edge(rect.right - frameRect.left, frameRect.width, Math.ceil);
    const bottom = edge(rect.bottom - frameRect.top, frameRect.height, Math.ceil);
    return new DOMRect(left, top, right - left, bottom - top);
  };
  const hostRect = host?.getBoundingClientRect();
  return {
    visible: localRect(viewport),
    window: localRect(buffer, true),
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    frameRect,
    scrolled,
    dx: hostRect ? frameRect.left - hostRect.left : 0,
    dy: hostRect ? frameRect.top - hostRect.top : 0,
  };
}

function selectOccurrence(
  range: Range,
  { textNode, startOffset, endOffset }: WordWiseDocOccurrence,
) {
  range.setStart(textNode, startOffset);
  range.setEnd(textNode, endOffset);
}

interface Columns {
  origin: number;
  width: number;
  pitch: number;
  rtl: boolean;
}
function getColumn(columns: Columns, x: number) {
  const { origin, pitch, rtl } = columns;
  return pitch > 0 ? Math.floor((rtl ? origin - x : x - origin) / pitch) : 0;
}

function clipLongBlock(
  occurrences: WordWiseDocOccurrence[],
  range: Range,
  window: DOMRect,
  columns: Columns | undefined,
) {
  const findBoundary = (before: (rect: DOMRect) => boolean) => {
    let low = 0;
    let high = occurrences.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const occ = occurrences[mid];
      if (!occ.textNode.isConnected || occ.endOffset > occ.textNode.length) return;
      selectOccurrence(range, occ);
      const rect = range.getBoundingClientRect();
      // With an unmeasurable inline node, source order cannot locate the
      // boundary. Fall back to checking this block's individual rectangles.
      if (!rect.width || !rect.height) return null;
      if (before(rect)) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  // Individual lines restart at the leading edge of a column, so compare
  // column indices rather than character x coordinates in source order.
  const leading = columns
    ? columns.rtl
      ? columns.origin - window.right
      : window.left - columns.origin
    : 0;
  const trailing = columns
    ? columns.rtl
      ? columns.origin - window.left
      : window.right - columns.origin
    : 0;
  const first = columns ? Math.floor((leading - columns.width) / columns.pitch) + 1 : 0;
  const last = columns ? Math.ceil(trailing / columns.pitch) - 1 : 0;
  const start = findBoundary((rect) =>
    columns
      ? getColumn(columns, columns.rtl ? rect.left : rect.right) < first
      : rect.bottom <= window.top,
  );
  const end = findBoundary((rect) =>
    columns
      ? getColumn(columns, columns.rtl ? rect.right : rect.left) <= last
      : rect.top < window.bottom,
  );
  if (start === null || end === null) return occurrences;
  if (start !== undefined && end !== undefined) return occurrences.slice(start, end);
}

interface WordGeometry {
  occ: WordWiseDocOccurrence;
  wordRects: DOMRect[];
  blockRect?: DOMRect;
  fontSize: number;
  color: string;
  isLinked: boolean;
}
interface PlacedItem extends WordWiseHitTarget {
  text: string;
  fontSize: number;
  color: string;
  caretTop: number;
}

let canvasContext: CanvasRenderingContext2D | null | undefined;
const glossWidths = new Map<string, number>();
function measureGloss(text: string, fontSize: number) {
  const key = `${fontSize}:${text}`;
  const cached = glossWidths.get(key);
  if (cached !== undefined) return cached;
  if (canvasContext === undefined) {
    // jsdom's canvas stub reports an error when no canvas backend is installed.
    canvasContext =
      typeof CanvasRenderingContext2D === "undefined"
        ? null
        : document.createElement("canvas").getContext("2d");
  }
  let width = 0;
  if (canvasContext) {
    const font = `400 ${fontSize}px ${WORDWISE_GLOSS_FONT_FAMILY}`;
    if (canvasContext.font !== font) canvasContext.font = font;
    width = canvasContext.measureText(text).width;
  } else {
    for (const char of text) {
      if (!/\p{M}/u.test(char)) width += char.charCodeAt(0) <= 127 ? 0.55 : 1;
    }
    width *= fontSize;
  }
  if (glossWidths.size >= 4096) glossWidths.clear();
  glossWidths.set(key, width);
  return width;
}

function placeGlosses(
  words: WordGeometry[],
  columns: Columns,
  columnLayout: boolean,
  rootBounds: DOMRect,
  columnTop: number,
  measure: MeasureGloss,
) {
  const lanes = new Map<string, PlacedItem>();
  const placedItems: PlacedItem[] = [];
  // Collision handling places successive glosses from left to right per line.
  words.sort((a, b) => a.wordRects[0].left - b.wordRects[0].left);
  for (const { occ, wordRects, blockRect, fontSize, color, isLinked } of words) {
    const anchor = wordRects[0];
    const center = (anchor.left + anchor.right) / 2;
    const col = getColumn(columns, center);
    const columnLeft = columns.rtl
      ? columns.origin - col * columns.pitch - columns.width
      : columns.origin + col * columns.pitch;
    const left = Math.max(columnLeft, blockRect?.left ?? Number.NEGATIVE_INFINITY);
    const right = Math.min(
      columnLeft + columns.width,
      blockRect?.right ?? Number.POSITIVE_INFINITY,
    );
    const band = Math.round(anchor.bottom / Math.max(4, anchor.height * 0.5));
    const line = `${col}:${band}`;
    const previous = lanes.get(line);
    const glossSize = fontSize * GLOSS_SCALE;
    let text = occ.aiGloss || occ.gloss;
    let width = measure(text, glossSize);
    const clamped = () => Math.max(left, Math.min(center - width / 2, right - width));
    const desired = () =>
      Math.max((previous?.glossRect.right ?? Number.NEGATIVE_INFINITY) + 2, clamped());
    const fits = (shift: number) =>
      desired() + width <= right + 0.5 && desired() - clamped() <= Math.max(shift, anchor.width);
    if (!fits(12)) {
      if (previous && previous.glossRect.width > width) {
        const shortened = previous.text.split(/[;；，、]/)[0].trim();
        if (shortened && shortened !== previous.text) {
          previous.text = shortened;
          const { x, y, height } = previous.glossRect;
          previous.glossRect = new DOMRect(
            x,
            y,
            measure(shortened, previous.fontSize * GLOSS_SCALE),
            height,
          );
        }
      }
      if (!fits(12)) {
        const shortened = text.split(/[;；，、]/)[0].trim();
        if (shortened && shortened !== text) {
          text = shortened;
          width = measure(text, glossSize);
        }
      }
    }
    if (!fits(18)) continue;
    const height = glossSize * GLOSS_LINE_HEIGHT;
    const idealTop = anchor.top - 3 - height;
    const minTop = columnLayout
      ? (col > 0 ? columnTop : rootBounds.top) + 1
      : Number.NEGATIVE_INFINITY;
    const top = Math.max(minTop, idealTop);
    const item = {
      occ,
      wordRects,
      isLinked,
      text,
      fontSize,
      color,
      glossRect: new DOMRect(desired(), top, width, height),
      caretTop: anchor.top + 2 + Math.min(top - idealTop, 2),
    };
    placedItems.push(item);
    lanes.set(line, item);
  }
  return placedItems;
}

function renderGlosses(state: WordWiseDocState, items: PlacedItem[], dx = 0, dy = 0) {
  const { overlay, renderedItems } = state;
  const ids = new Set(items.map(({ occ }) => occ.id));
  const reusable: RenderedItem[] = [];
  for (const [id, item] of renderedItems) {
    if (ids.has(id)) continue;
    reusable.push(item);
    renderedItems.delete(id);
  }
  const owner = overlay.ownerDocument;
  const additions = owner.createDocumentFragment();
  for (const placed of items) {
    const {
      occ,
      glossRect,
      wordRects: [anchor],
      text,
      fontSize,
      color,
      caretTop,
    } = placed;
    let rendered = renderedItems.get(occ.id) ?? reusable.pop();
    if (!rendered) {
      const item = owner.createElementNS(XHTML, "div");
      item.className = "readany-wordwise-item";
      const gloss = owner.createElementNS(XHTML, "span");
      gloss.className = "readany-wordwise-gloss";
      const caret = owner.createElementNS(XHTML, "span");
      caret.className = "readany-wordwise-caret";
      item.append(gloss, caret);
      additions.append(item);
      rendered = { item, gloss, caret };
    }
    const { item, gloss, caret, placement } = rendered;
    // Both children use iframe-local geometry relative to the layer. The
    // sibling view supplies positioning as the reader animates or scrolls.
    const left = `${dx}px`;
    const top = `${dy}px`;
    if (item.style.left !== left) item.style.left = left;
    if (item.style.top !== top) item.style.top = top;
    if (placement?.fontSize !== fontSize) item.style.fontSize = `${fontSize}px`;
    if (placement?.color !== color) item.style.color = color;
    if (placement?.glossRect.left !== glossRect.left) gloss.style.left = `${glossRect.left}px`;
    if (placement?.glossRect.top !== glossRect.top) gloss.style.top = `${glossRect.top}px`;
    if (placement?.text !== text) gloss.textContent = text;
    if (placement?.wordRects.length !== placed.wordRects.length)
      caret.hidden = placed.wordRects.length > 1;
    if (placement?.wordRects[0].left !== anchor.left) caret.style.left = `${anchor.left}px`;
    if (placement?.caretTop !== caretTop) caret.style.top = `${caretTop}px`;
    if (placement?.wordRects[0].width !== anchor.width) caret.style.width = `${anchor.width}px`;
    rendered.placement = placed;
    renderedItems.set(occ.id, rendered);
  }
  for (const { item } of reusable) item.remove();
  if (additions.firstChild) overlay.append(additions);
  state.hitTargets = items;
}

export function layoutWordWiseGlosses(doc: Document, options?: LayoutOptions, rescanned = false) {
  const state = states.get(doc);
  const win = doc.defaultView;
  if (!state || !win) return;
  const root = doc.documentElement;
  const viewport = root.matches(".vrtl, .vltr") ? undefined : getViewport(win);
  if (!viewport) {
    if (state.renderedItems.size) {
      state.overlay.replaceChildren();
      state.renderedItems.clear();
      state.hitTargets = [];
      root.removeAttribute("data-ww-hover");
    }
    state.lastLayoutKey = "";
    state.renderedWindow = undefined;
    return;
  }
  const rescan = () => {
    if (rescanned) return;
    const [, dictionary, level, known, custom] = state.rescanArgs;
    const occurrences = injectWordWise(
      doc,
      dictionary,
      level,
      known,
      undefined,
      custom,
      state.onRescan,
    );
    state.onRescan?.(occurrences);
    layoutWordWiseGlosses(doc, options, true);
  };
  // Probe previously measured text before accepting a geometry cache hit.
  if (
    state.visibleOccurrences.some(
      (occ) => !occ.textNode.isConnected || occ.endOffset > occ.textNode.length,
    )
  ) {
    rescan();
    return;
  }

  const { visible, window, frameRect, viewportWidth, viewportHeight, scrolled, dx, dy } = viewport;
  const css = win.getComputedStyle(root);
  const body = win.getComputedStyle(doc.body);
  if (/^vertical-/.test(body.writingMode)) {
    removeWordWise(doc);
    return;
  }
  const rootBounds = root.getBoundingClientRect();
  const paddingLeft = Number.parseFloat(css.paddingLeft) || 0;
  const paddingRight = Number.parseFloat(css.paddingRight) || 0;
  const paddingTop = Number.parseFloat(css.paddingTop) || 0;
  const columnGap = Number.parseFloat(css.columnGap) || 0;
  const requestedWidth = Number.parseFloat(css.columnWidth);
  const columnLayout = !scrolled && Number.isFinite(requestedWidth);
  const geometryKey = [
    frameRect.width,
    frameRect.height,
    viewportWidth,
    viewportHeight,
    scrolled,
    dx,
    dy,
    rootBounds.left,
    rootBounds.top,
    rootBounds.width,
    rootBounds.height,
    columnLayout,
    requestedWidth,
    columnGap,
    paddingLeft,
    paddingRight,
    paddingTop,
    body.direction,
    body.fontSize,
    body.lineHeight,
    body.color,
    state.glossVersion,
  ].join("|");
  const renderedWindow = state.renderedWindow;
  if (state.lastLayoutKey === geometryKey && renderedWindow) {
    // Reserve more of the buffer after a settled page turn, while letting
    // scrolling and swipes reuse what is already drawn.
    const marginX = options?.refillBuffer && !scrolled ? viewportWidth * 0.5 : 0;
    const marginY = scrolled ? viewportHeight * (options?.refillBuffer ? 0.5 : 0.1) : 0;
    if (
      visible.left >= renderedWindow.left + (renderedWindow.left > 0 ? marginX : 0) &&
      visible.right <=
        renderedWindow.right - (renderedWindow.right < frameRect.width ? marginX : 0) &&
      visible.top >= renderedWindow.top + (renderedWindow.top > 0 ? marginY : 0) &&
      visible.bottom <=
        renderedWindow.bottom - (renderedWindow.bottom < frameRect.height ? marginY : 0)
    )
      return;
  }

  const inner = rootBounds.width - paddingLeft - paddingRight;
  const count = columnLayout
    ? Math.max(1, Math.floor((inner + columnGap + 1) / (requestedWidth + columnGap)))
    : 1;
  const width = (inner + columnGap) / count - columnGap;
  const rtl = columnLayout && body.direction === "rtl";
  const columns = {
    width,
    rtl,
    origin: rtl ? rootBounds.right - paddingRight : rootBounds.left + paddingLeft,
    pitch: columnLayout ? width + columnGap : 0,
  };
  const range = doc.createRange();
  if (!range.getClientRects) return;
  const words: WordGeometry[] = [];
  const visibleOccurrences: WordWiseDocOccurrence[] = [];
  const parentStyles = new Map<Element, CSSStyleDeclaration>();
  for (const [block, occurrences] of state.byBlock) {
    if (!block.isConnected) {
      rescan();
      return;
    }
    const bounds = block.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !intersects(bounds, window)) continue;
    const visible =
      occurrences.length > 40 && (!columnLayout || columns.pitch > 0)
        ? clipLongBlock(occurrences, range, window, columnLayout ? columns : undefined)
        : occurrences;
    if (!visible) {
      rescan();
      return;
    }
    const blockRects = columnLayout ? Array.from(block.getClientRects()) : [bounds];
    for (const occ of visible) {
      if (!occ.textNode.isConnected || occ.endOffset > occ.textNode.length) {
        rescan();
        return;
      }
      visibleOccurrences.push(occ);
      selectOccurrence(range, occ);
      const wordRects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      const anchor = wordRects[0];
      if (!anchor || !wordRects.some((rect) => intersects(rect, window))) continue;
      const parent = occ.textNode.parentElement ?? block;
      const style = parentStyles.get(parent) ?? win.getComputedStyle(parent);
      parentStyles.set(parent, style);
      if (style.visibility === "hidden") continue;
      const center = (anchor.left + anchor.right) / 2;
      const blockRect = blockRects.find((rect) =>
        contains(rect, { x: center, y: anchor.top + anchor.height / 2 }),
      );
      words.push({
        occ,
        wordRects,
        blockRect,
        isLinked: !!parent.closest(INTERACTIVE),
        fontSize: Number.parseFloat(style.fontSize) || Number.parseFloat(body.fontSize) || 16,
        color: style.color || body.color,
      });
    }
  }
  const items = placeGlosses(
    words,
    columns,
    columnLayout,
    rootBounds,
    rootBounds.top + paddingTop,
    options?.measureText ?? measureGloss,
  );
  renderGlosses(state, items, dx, dy);
  state.visibleOccurrences = visibleOccurrences;
  state.lastLayoutKey = geometryKey;
  state.renderedWindow = window;
  root.setAttribute("data-ww-ready", "");
}
