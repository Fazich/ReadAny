import type { FoliateView } from "@/hooks/reader/useFoliateView";
import { getDirection } from "@/lib/reader/document-loader";
import type { ResolvedTheme as AppTheme } from "@/lib/theme";
import { cleanText, isTTSFootnoteMarker, shouldSkipTTSNode } from "@readany/core/tts";
import {
  buildJustifyCss,
  detectJustifyCapabilities,
  pinAlignedBrContainers,
  unpinAlignedBrContainers,
  type JustifyCapabilities,
} from "@readany/core/reader/justified-text";

export const THEME_COLORS: Record<AppTheme, { bg: string; fg: string; link: string }> = {
  light: { bg: "#ffffff", fg: "#1a1a1a", link: "#2563eb" },
  dark: { bg: "#1c1c1e", fg: "#e8e8ed", link: "#60a5fa" },
  oled: { bg: "#000000", fg: "#e8e8ed", link: "#60a5fa" },
  sepia: { bg: "#f0e6d2", fg: "#3d2b1f", link: "#6b4c2a" },
};

export const READER_OVERRIDE_STYLE_ID = "readany-reader-override-style";

/**
 * Justified body text — the full engine lives in core
 * (packages/core/src/reader/justified-text.ts) and is shared with the mobile
 * reader WebView: capability fallbacks for @layer/:has-less webviews, CSS
 * generation (layered / :where()-zeroed / bare per capability set), and the
 * alignment pinning with original-inline-value restore. This file only adds
 * the desktop runtime bits: capability memoization for the app's own webview,
 * and the Client Hints lookup for the full WebView2 build shown in About
 * (see lib/webview-info.ts).
 */
let justifyCapabilitiesCache: JustifyCapabilities | null = null;

function getJustifyCapabilities(): JustifyCapabilities {
  if (!justifyCapabilitiesCache) {
    justifyCapabilitiesCache = detectJustifyCapabilities(window);
  }
  return justifyCapabilitiesCache;
}

export function getJustifyCss(): string {
  return buildJustifyCss(getJustifyCapabilities());
}

function preserveAlignedBrContainers(doc: Document) {
  pinAlignedBrContainers(doc, getJustifyCapabilities());
}

/**
 * Unified per-document justify sync: tag the root so the @layer CSS scopes to
 * horizontal text, always unpin (clean undo), then pin author-aligned <br>
 * blocks when justify is on and the layout is supported. Mirrors the mobile
 * justified-text.js apply().
 */
export function syncJustifyForDoc(doc: Document, enabled: boolean) {
  if (!doc) return;
  // Reuse the reader's existing getDirection (already called on section load)
  // to detect vertical writing — document-level, per section, matching foliate.
  const isUnsupported = getDirection(doc).vertical;
  const root = doc.documentElement;
  if (root) {
    if (isUnsupported) {
      root.setAttribute("data-readany-vertical", "");
    } else {
      root.removeAttribute("data-readany-vertical");
    }
  }
  // Idempotent: only unpin when justify is disabled or the layout is
  // unsupported. When enabled we must NOT unpin first — re-running this on a
  // later render (after the justify stylesheet is already injected) would
  // clear a pinned center, and re-reading the alignment would see `start`
  // (from :has(> br)) instead of the book's center, dropping the alignment.
  if (!enabled || isUnsupported) {
    unpinAlignedBrContainers(doc);
    return;
  }
  preserveAlignedBrContainers(doc);
}

export function getThemeColors(theme: AppTheme) {
  return THEME_COLORS[theme];
}

/** Per-theme CSS filter applied to PDF pages (fixed layout) in dark/sepia mode. */
export const PDF_THEME_FILTERS: Partial<Record<AppTheme, string>> = {
  dark: "invert(0.89)",
  oled: "invert(1)",
  // Numerically tuned (invert->sepia->contrast->brightness) so a white PDF page
  // maps almost exactly to the sepia background #f0e6d2 (rgb 240,230,210);
  // text lands on a readable warm dark brown.
  sepia: "invert(0.245) sepia(0.286) contrast(1.328) brightness(1.005)",
};

export function getSelectionRange(selection?: Selection | null): Range | null {
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  return range.collapsed ? null : range;
}

export function getRangeTextWithoutRuby(range: Range, fallback = ""): string {
  try {
    const fragment = range.cloneContents();
    for (const node of fragment.querySelectorAll("rt, rp")) {
      node.remove();
    }
    for (const node of fragment.querySelectorAll("br")) {
      node.replaceWith(fragment.ownerDocument.createTextNode("\n"));
    }
    const text = fragment.textContent?.trim();
    if (text) return text;
  } catch {
    // Fall back to the browser selection text if cloning fails.
  }
  return fallback.trim();
}

function getSelectionEndRect(range: Range | null): DOMRect | null {
  if (!range) return null;

  try {
    const caretRange = range.cloneRange();
    caretRange.collapse(false);
    const caretRects = Array.from(caretRange.getClientRects()).filter(
      (rect) => rect.width >= 0 && rect.height > 0,
    );
    if (caretRects.length) {
      return caretRects[caretRects.length - 1];
    }
  } catch {
    // Fall through to the last client rect.
  }

  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  return rects[rects.length - 1] || range.getBoundingClientRect();
}

export type SelectionDragPoint = {
  x: number;
  y: number;
  updatedAt: number;
};

export function getSelectionAdvanceIntent(
  view: FoliateView | null,
  selectionRange: Range | null,
  lastLocationRange?: Range,
  dragPoint?: SelectionDragPoint | null,
) {
  if (!view || !selectionRange || !lastLocationRange) return null;

  try {
    if (selectionRange.compareBoundaryPoints(Range.END_TO_END, lastLocationRange) >= 0) {
      return "next";
    }
    if (selectionRange.compareBoundaryPoints(Range.START_TO_START, lastLocationRange) <= 0) {
      return "prev";
    }
  } catch {
    // Fall through to edge-proximity heuristics.
  }

  try {
    const edgeRect = getSelectionEndRect(selectionRange);
    const doc = selectionRange.endContainer.ownerDocument;
    if (!doc) return null;
    const win = doc.defaultView;
    const viewportWidth = Math.max(win?.innerWidth || 0, doc.documentElement?.clientWidth || 0);
    const viewportHeight = Math.max(win?.innerHeight || 0, doc.documentElement?.clientHeight || 0);
    if (viewportWidth <= 0 || viewportHeight <= 0) return null;

    const point =
      dragPoint && Date.now() - dragPoint.updatedAt < 1000
        ? dragPoint
        : edgeRect
          ? { x: edgeRect.right, y: edgeRect.bottom, updatedAt: Date.now() }
          : null;
    if (!point) return null;

    const isRtl = !!(view.book && view.book.dir === "rtl");
    const horizontalInset = Math.max(132, Math.min(420, viewportWidth * 0.3));
    const verticalInset = Math.max(140, Math.min(360, viewportHeight * 0.28));
    const inBottomBand = point.y >= viewportHeight - verticalInset;

    if (isRtl) {
      if (point.x <= horizontalInset) return "next";
      if (dragPoint && point.x >= viewportWidth - horizontalInset) return "prev";
      if (inBottomBand && point.x <= viewportWidth * 0.74) return "next";
      if (dragPoint && inBottomBand && point.x >= viewportWidth * 0.88) return "prev";
    } else {
      if (point.x >= viewportWidth - horizontalInset) return "next";
      if (dragPoint && point.x <= horizontalInset) return "prev";
      if (inBottomBand && point.x >= viewportWidth * 0.26) return "next";
      if (dragPoint && inBottomBand && point.x <= viewportWidth * 0.12) return "prev";
    }

    return null;
  } catch {
    return null;
  }
}

export function normalizeTTSSegmentText(text?: string | null) {
  return cleanText(String(text || ""));
}

export function acceptTTSNode(node: Node) {
  if (!node.nodeValue?.trim()) return NodeFilter.FILTER_SKIP;
  if (isTTSFootnoteMarker(node.nodeValue)) return NodeFilter.FILTER_REJECT;
  const parent = (node as Text).parentElement;
  return shouldSkipTTSNode(parent) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
}

export function getTTSSegmentIdentity(cfi?: string | null, text?: string | null) {
  return `${cfi || ""}::${normalizeTTSSegmentText(text)}`;
}

export type PaginatedVisibleRange = {
  left: number;
  right: number;
  source: "renderer" | "legacy-offset" | "size-fallback";
};

export type RendererContent = {
  doc?: Document | null;
  index?: number | null;
  overlayer?: {
    add: (key: string, range: Range, draw: unknown, options?: unknown) => void;
    remove: (key: string) => void;
    hitTest?: (point: { x: number; y: number }) => [string?, Range?];
  } | null;
};

export function getRendererContents(view: FoliateView | null): RendererContent[] {
  return (view?.renderer?.getContents?.() ?? []) as RendererContent[];
}

function getPaginatedVisibleRangeCandidates(renderer: {
  start?: unknown;
  end?: unknown;
  size?: unknown;
}): PaginatedVisibleRange[] {
  const start = Number(renderer.start ?? 0);
  const end = Number(renderer.end ?? 0);
  const size = Number(renderer.size ?? 0);
  const candidates: PaginatedVisibleRange[] = [];

  if (Number.isFinite(start) && Number.isFinite(size) && size > 0) {
    candidates.push({ left: start - size, right: start, source: "legacy-offset" });
    candidates.push({ left: start, right: start + size, source: "size-fallback" });
  }

  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    candidates.push({ left: start, right: end, source: "renderer" });
  }

  return candidates.filter(
    (candidate, index, list) =>
      candidate.right > candidate.left &&
      list.findIndex((item) => item.left === candidate.left && item.right === candidate.right) ===
        index,
  );
}

export function rectIntersectsPaginatedRange(rect: DOMRect, range: PaginatedVisibleRange) {
  return rect.right > range.left && rect.left < range.right;
}

function scorePaginatedVisibleRange(doc: Document, range: PaginatedVisibleRange) {
  if (!doc.body) return 0;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: acceptTTSNode,
  });
  let score = 0;
  let visited = 0;
  for (
    let textNode = walker.nextNode() as Text | null;
    textNode && visited < 500;
    textNode = walker.nextNode() as Text | null
  ) {
    visited += 1;
    const text = normalizeTTSSegmentText(textNode.nodeValue);
    if (!text) continue;
    try {
      const textRange = doc.createRange();
      textRange.selectNodeContents(textNode);
      const rects = Array.from(textRange.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      if (rects.some((rect) => rectIntersectsPaginatedRange(rect, range))) {
        score += Math.min(text.length, 120);
      }
    } catch {
      // Ignore nodes that cannot be measured.
    }
  }
  return score;
}

export function pickPaginatedVisibleRange(
  doc: Document,
  renderer: { start?: unknown; end?: unknown; size?: unknown },
) {
  const candidates = getPaginatedVisibleRangeCandidates(renderer);
  if (candidates.length <= 1) return candidates[0] ?? null;

  const legacyRange = candidates.find((range) => range.source === "legacy-offset") ?? null;
  if (legacyRange && scorePaginatedVisibleRange(doc, legacyRange) > 0) {
    return legacyRange;
  }

  const rendererRange = candidates.find((range) => range.source === "renderer") ?? null;
  if (rendererRange && scorePaginatedVisibleRange(doc, rendererRange) > 0) {
    return rendererRange;
  }

  const fallbackRange = candidates.find((range) => range.source === "size-fallback") ?? null;
  if (fallbackRange && scorePaginatedVisibleRange(doc, fallbackRange) > 0) {
    return fallbackRange;
  }

  return legacyRange ?? rendererRange ?? fallbackRange ?? candidates[0];
}

export function getIframeClickMetrics(doc: Document, container: HTMLElement | null, clientX: number) {
  const iframe = doc.defaultView?.frameElement as HTMLIFrameElement | null;
  if (!iframe || !container) return null;

  const iframeRect = iframe.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const scaleX = iframe.clientWidth > 0 ? iframeRect.width / iframe.clientWidth : 1;
  const x = iframeRect.left + clientX * scaleX - containerRect.left;
  if (containerRect.width <= 0) return null;
  return {
    fraction: Math.max(0, Math.min(1, x / containerRect.width)),
    x,
    scaleX,
    iframeClientWidth: iframe.clientWidth,
    iframeRect: {
      left: iframeRect.left,
      width: iframeRect.width,
    },
    containerRect: {
      left: containerRect.left,
      width: containerRect.width,
    },
  };
}

function isFootnoteMarkerText(text: string): boolean {
  const value = text.replace(/\s+/g, "").trim();
  if (!value) return false;
  if (value === "注" || value === "註") return true;
  return /^[\[\(（【〔［]?(?:\d{1,4}|[一二三四五六七八九十百千万零〇两]{1,8}|[ivxlcdmIVXLCDM]{1,10})[\]\)）】〕］]?$/.test(
    value,
  );
}

function getHrefFragmentId(href?: string | null): string | null {
  if (!href) return null;
  const hashIndex = href.indexOf("#");
  if (hashIndex < 0 || hashIndex === href.length - 1) return null;
  try {
    return decodeURIComponent(href.slice(hashIndex + 1));
  } catch {
    return href.slice(hashIndex + 1);
  }
}

function findElementByFragmentId(doc: Document, fragmentId: string | null): Element | null {
  if (!fragmentId) return null;
  const byId = doc.getElementById(fragmentId);
  if (byId) return byId;
  return doc.getElementsByName(fragmentId)[0] ?? null;
}

function isFootnoteLikeElement(element: Element | null): boolean {
  if (!element) return false;
  const haystack = [
    element.id,
    element.getAttribute("role"),
    element.getAttribute("type"),
    element.getAttribute("epub:type"),
    element.className,
  ]
    .map((value) => String(value || "").toLowerCase())
    .join(" ");
  return /\b(doc-)?(noteref|footnote|endnote|rearnote|note)\b|fn(ref)?|duokan-footnote|calibre-footnote/.test(
    haystack,
  );
}

export function isLikelyFootnoteLink(anchor: HTMLAnchorElement, href?: string | null): boolean {
  const rawHref = anchor.getAttribute("href") || href || "";
  const hrefLower = rawHref.toLowerCase();
  const markerText = isFootnoteMarkerText(anchor.textContent || "");
  if (
    isFootnoteLikeElement(anchor) ||
    isFootnoteLikeElement(anchor.closest("sup, span, a, [role], [type], [epub\\:type]"))
  ) {
    return true;
  }
  if (
    /(^|[#/_-])(fn|footnote|endnote|note|noteref|duokan-footnote|calibre-footnote)/i.test(hrefLower)
  ) {
    return true;
  }
  return markerText && Boolean(getHrefFragmentId(rawHref));
}

function getElementPreviewText(element: Element | Range | null): string {
  if (!element) return "";
  const cloned =
    element instanceof Range
      ? element.cloneContents()
      : element.cloneNode(true) instanceof DocumentFragment
        ? (element.cloneNode(true) as DocumentFragment)
        : (() => {
            const fragment = document.createDocumentFragment();
            fragment.appendChild(element.cloneNode(true));
            return fragment;
          })();

  for (const node of Array.from(cloned.querySelectorAll("script, style, rt, rp, a[href]"))) {
    const text = node.textContent || "";
    if (node.matches("a[href]") && !isFootnoteMarkerText(text)) continue;
    node.remove();
  }

  return cleanText(cloned.textContent || "").slice(0, 600);
}

/**
 * Resolve the element whose text should preview a footnote. Well-formed books
 * put the footnote id on a block container (<aside>), but many real-world
 * books put it on the inline marker itself ("[2]" / "(1)") whose parent block
 * carries the actual note. Walk up while a node's own (marker-stripped) text
 * is empty and return the first ancestor that yields note text - no tag-name
 * or length heuristics, independent of markup style.
 */
function findFootnotePreviewElement(element: Element): Element {
  const doc = element.ownerDocument;
  let node: Element | null = element;
  while (node && node !== doc.body) {
    if (getElementPreviewText(node).trim()) return node;
    node = node.parentElement;
  }
  return element;
}

export async function resolveFootnotePreviewText(
  view: FoliateView | null,
  anchor: HTMLAnchorElement,
  href?: string | null,
): Promise<string> {
  const rawHref = anchor.getAttribute("href") || href || "";
  const sourceDoc = anchor.ownerDocument;
  const localTarget = findElementByFragmentId(sourceDoc, getHrefFragmentId(rawHref));
  if (localTarget && (isFootnoteLikeElement(localTarget) || isLikelyFootnoteLink(anchor, href))) {
    return getElementPreviewText(findFootnotePreviewElement(localTarget));
  }

  if (!view?.resolveNavigation || !href) return "";
  try {
    const resolved = await Promise.resolve(view.resolveNavigation(href));
    const targetIndex = resolved?.index;
    if (typeof targetIndex !== "number") return "";
    const currentContent = view.renderer
      ?.getContents?.()
      ?.find((item: { index?: number }) => item.index === targetIndex);
    const targetDoc =
      (currentContent?.doc as Document | undefined) ??
      (await view.book?.sections?.[targetIndex]?.createDocument?.());
    if (!targetDoc) return "";
    const target = typeof resolved.anchor === "function" ? resolved.anchor(targetDoc) : null;
    if (!target) return "";
    return getElementPreviewText(
      target instanceof Element ? findFootnotePreviewElement(target) : target,
    );
  } catch {
    return "";
  }
}

export function getFootnotePreviewKey(anchor: HTMLAnchorElement, href?: string | null): string {
  return [
    anchor.ownerDocument.location?.href || "",
    anchor.getAttribute("href") || href || "",
    anchor.textContent?.trim() || "",
  ].join("::");
}

export interface FootnotePreview {
  key: string;
  text: string;
  left: number;
  width: number;
  maxHeight: number;
  placement: "above" | "below";
  top?: number;
  bottom?: number;
}

export function getAnchorPreviewPosition(
  anchor: HTMLAnchorElement,
  container: HTMLElement | null,
): Omit<FootnotePreview, "key" | "text"> | null {
  if (!container) return null;
  const rect = anchor.getBoundingClientRect();
  const iframe = anchor.ownerDocument.defaultView?.frameElement as HTMLIFrameElement | null;
  const iframeRect = iframe?.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const scaleX =
    iframe && iframe.clientWidth > 0 && iframeRect ? iframeRect.width / iframe.clientWidth : 1;
  const scaleY =
    iframe && iframe.clientHeight > 0 && iframeRect ? iframeRect.height / iframe.clientHeight : 1;
  const anchorX =
    (iframeRect?.left ?? 0) + rect.left * scaleX + (rect.width * scaleX) / 2 - containerRect.left;
  const anchorTop = (iframeRect?.top ?? 0) + rect.top * scaleY - containerRect.top;
  const anchorBottom = anchorTop + rect.height * scaleY;
  const width = Math.max(180, Math.min(360, containerRect.width - 32));
  const maxLeft = Math.max(16, containerRect.width - width - 16);
  const left = Math.max(16, Math.min(maxLeft, anchorX - width / 2));
  const belowTop = anchorBottom + 12;
  const belowSpace = containerRect.height - belowTop - 16;
  const aboveSpace = anchorTop - 16;
  const placement = belowSpace < 120 && aboveSpace > belowSpace ? "above" : "below";
  const maxHeight =
    placement === "above"
      ? Math.max(96, Math.min(260, aboveSpace - 10))
      : Math.max(96, Math.min(260, belowSpace));
  const top = Math.max(16, Math.min(containerRect.height - maxHeight - 16, belowTop));
  return {
    left,
    width,
    maxHeight,
    placement,
    ...(placement === "above"
      ? { bottom: Math.max(16, containerRect.height - anchorTop + 10) }
      : { top }),
  };
}

export function getChapterThemeStyles(theme: AppTheme) {
  const isDark = theme === "dark" || theme === "oled";
  const { bg, fg } = THEME_COLORS[theme];
  return `
html {
  --theme-bg-color: ${bg};
  --readany-translation-fg: ${isDark ? "#a1a1a8" : theme === "sepia" ? "#6a5642" : "#6b7280"};
  --readany-translation-border: ${isDark ? "#4b5563" : theme === "sepia" ? "#c8b49a" : "#d1d5db"};
}
html, body {
  background-color: ${bg} !important;
  color: ${fg} !important;
}
${isDark ? "img:not([data-readany-no-dim]) { filter: brightness(0.85); }" : ""}
`;
}
