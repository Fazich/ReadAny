import { DocumentLoader } from "@/lib/reader/document-loader";
import type { BookDoc, BookFormat } from "@/lib/reader/document-loader";
import { resolveDesktopDataPath } from "@/lib/storage/desktop-library-root";
import { useCallback, useEffect, useRef, useState } from "react";

export const REFLOWABLE_CHARACTERS_PER_LOCATION = 1500;
export const MAX_TRACKED_LOCATION_DELTA = 20;
export const MAX_TRACKED_PAGE_DELTA = 20;
export const MAX_TRACKED_FRACTION_DELTA = 0.08;
export const INITIAL_PROGRESS_RESTORE_GUARD_MS = 1800;
export const PROGRAMMATIC_NAV_GUARD_MS = 1200;
export const FIXED_LAYOUT_ZOOM_MIN = 0.5;
export const FIXED_LAYOUT_ZOOM_MAX = 3;
export const FIXED_LAYOUT_ZOOM_STEP = 0.1;
export const INITIAL_LOCATION_CHAPTER_PREFIX = "chapter:";
export const BOOK_IMPORT_FILTERS = [
  {
    name: "Books",
    extensions: ["epub", "pdf", "mobi", "azw", "azw3", "cbz", "fb2", "fbz", "txt", "umd"],
  },
];

export function normalizeFixedLayoutZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const rounded = Math.round(value * 10) / 10;
  return Math.min(FIXED_LAYOUT_ZOOM_MAX, Math.max(FIXED_LAYOUT_ZOOM_MIN, rounded));
}

function countReadableCharacters(doc: Document): number {
  const rawText = doc.body?.textContent ?? "";
  const normalizedText = rawText.replace(/\s+/g, "");
  return normalizedText.length;
}

export async function measureReflowableBookCharacters(bookDoc: BookDoc): Promise<number | null> {
  const sections = bookDoc.sections ?? [];
  if (sections.length === 0) return null;

  let totalCharacters = 0;

  for (const section of sections) {
    try {
      const doc = await section.createDocument();
      const sectionCharacters = countReadableCharacters(doc);
      if (sectionCharacters > 0) {
        totalCharacters += sectionCharacters;
      }
    } catch (error) {
      console.warn("[ReaderView] Failed to measure section characters", {
        href: section.href,
        error,
      });
    }
  }

  return totalCharacters > 0 ? totalCharacters : null;
}

// --- Tauri file loading ---
async function loadFileAsBlob(filePath: string): Promise<Blob> {
  // Resolve managed relative paths (e.g., "books/{id}.epub") to the active desktop library root.
  const resolvedPath = await resolveDesktopDataPath(filePath);

  try {
    const { convertFileSrc } = await import("@tauri-apps/api/core");
    const assetUrl =
      resolvedPath.startsWith("asset://") || resolvedPath.startsWith("http")
        ? resolvedPath
        : convertFileSrc(resolvedPath);
    const response = await fetch(assetUrl);
    if (!response.ok) throw new Error(`fetch failed: ${response.status}`);
    return await response.blob();
  } catch {
    const { readFile } = await import("@tauri-apps/plugin-fs");
    const fileBytes = await readFile(resolvedPath);
    return new Blob([fileBytes]);
  }
}

// --- Blob cache ---
const fileBlobCache = new Map<string, Blob>();
const MAX_CACHE_SIZE = 5;

/** Remove a specific file from the blob cache (called on tab close / hibernate) */
export function evictBlobCache(filePath: string): void {
  fileBlobCache.delete(filePath);
}

/** Clear all entries from the blob cache */
export function clearBlobCache(): void {
  fileBlobCache.clear();
}

async function getCachedBlob(filePath: string): Promise<Blob> {
  const cached = fileBlobCache.get(filePath);
  if (cached) return cached;

  const blob = await loadFileAsBlob(filePath);

  if (fileBlobCache.size >= MAX_CACHE_SIZE) {
    const firstKey = fileBlobCache.keys().next().value;
    if (firstKey) fileBlobCache.delete(firstKey);
  }
  fileBlobCache.set(filePath, blob);
  return blob;
}

export function getTTSSegmentIdentity(
  segment: { text?: string | null; cfi?: string | null } | null | undefined,
) {
  return `${segment?.cfi || ""}::${String(segment?.text || "")
    .replace(/\s+/g, " ")
    .trim()}`;
}

export function getAdjacentTTSSectionIndex(
  currentIndex: number | null | undefined,
  totalSections: number | null | undefined,
  direction: "previous" | "next",
): number | null {
  if (typeof currentIndex !== "number" || !Number.isInteger(currentIndex) || currentIndex < 0) {
    return null;
  }

  const targetIndex = direction === "next" ? currentIndex + 1 : currentIndex - 1;
  if (targetIndex < 0) return null;

  if (typeof totalSections === "number" && Number.isFinite(totalSections)) {
    if (totalSections <= 0 || targetIndex >= totalSections) return null;
  }

  return targetIndex;
}

/**
 * Load a book file from disk and parse it with DocumentLoader.
 * Returns both the BookDoc and detected format.
 */
export async function loadAndParseBook(
  filePath: string,
): Promise<{ bookDoc: BookDoc; format: BookFormat }> {
  console.log("[loadAndParseBook] start, filePath:", filePath);
  const blob = await getCachedBlob(filePath);
  console.log("[loadAndParseBook] blob loaded, size:", blob.size);

  const fileName = filePath.split("/").pop() || "book.epub";
  const file = new File([blob], fileName, {
    type: blob.type || "application/octet-stream",
  });

  const loader = new DocumentLoader(file);
  const { book, format } = await loader.open();
  console.log("[loadAndParseBook] parsed, format:", format, "sections:", book.sections?.length);
  return { bookDoc: book, format };
}

// --- Auto-hide controls hook ---
// Strategy:
// - Toolbar/FooterBar each have an invisible hover trigger zone (onMouseEnter → show)
// - Inside iframe: any single-click toggles visibility (no coordinate conversion needed)
// - Tauri's window.screenX is unreliable, so we avoid screen-to-page coord mapping
// - When clicking inside a selection, the click is not forwarded (handled in iframe-event-handlers)

export function useAutoHideControls(
  containerRef: React.RefObject<HTMLDivElement | null>,
  bookKey: string,
  onPrev?: () => void,
  onNext?: () => void,
  delay = 2000,
  keepVisible = false,
  isDoublePage = false,
  isScrollMode = false,
  isFixedLayout = false,
) {
  const [isVisible, setIsVisible] = useState(true);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isHoveringRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const hideAfterDelay = useCallback(() => {
    if (keepVisible || isHoveringRef.current) return;
    clearTimer();
    timeoutRef.current = setTimeout(() => setIsVisible(false), delay);
  }, [clearTimer, delay, keepVisible]);

  const showAndScheduleHide = useCallback(() => {
    setIsVisible(true);
    hideAfterDelay();
  }, [hideAfterDelay]);

  // Listen for iframe events
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      void (async () => {
        const data = event.data;
        if (!containerRef.current) return;
        if (data?.type !== "iframe-single-click" && data?.type !== "viewer-single-click") return;
        if (data.bookKey !== bookKey) return;

        const viewWidth = containerRef.current.getBoundingClientRect().width;

        // Use xFraction from iframe (accounts for CSS columns scroll offset).
        // For viewer-single-click (outside iframe), compute from clientX / viewWidth.
        let fraction: number;
        if (typeof data.xFraction === "number" && data.xFraction >= 0 && data.xFraction <= 1) {
          fraction = data.xFraction;
        } else {
          fraction = Number(data.clientX ?? 0) / viewWidth;
        }

        // Double-page: left 33% = prev, right 33% = next, middle 34% = toggle
        // Single-page: left/right 40% = nav, middle 20% = toggle
        const leftNavEnd = isDoublePage ? 0.33 : 0.4;
        const rightNavStart = isDoublePage ? 0.67 : 0.6;
        const source = data.type === "iframe-single-click" ? "iframe" : "shell";

        const toggleControls = () => {
          console.log("[ReaderTap][reader:action]", {
            bookKey,
            source,
            action: "toggle-controls",
            fraction,
            isDoublePage,
            isScrollMode,
            leftNavEnd,
            rightNavStart,
          });
          setIsVisible((prev) => {
            if (prev) {
              clearTimer();
              return false;
            }
            showAndScheduleHide();
            return true;
          });
        };

        console.log("[ReaderTap][reader:message]", {
          bookKey,
          source,
          rawType: data.type,
          clientX: data.clientX,
          xFraction: data.xFraction,
          computedFraction: fraction,
          viewWidth,
          isDoublePage,
          isScrollMode,
          isFixedLayout,
          leftNavEnd,
          rightNavStart,
        });

        if (isScrollMode) {
          toggleControls();
          return;
        }

        if (fraction > leftNavEnd && fraction < rightNavStart) {
          // Middle zone: toggle toolbar
          toggleControls();
          return;
        }

        clearTimer();
        setIsVisible(false);

        if (fraction <= leftNavEnd) {
          console.log("[ReaderTap][reader:action]", {
            bookKey,
            source,
            action: "prev",
            fraction,
            isDoublePage,
            leftNavEnd,
            rightNavStart,
          });
          onPrev?.();
        } else {
          console.log("[ReaderTap][reader:action]", {
            bookKey,
            source,
            action: "next",
            fraction,
            isDoublePage,
            leftNavEnd,
            rightNavStart,
          });
          onNext?.();
        }
      })();
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [
    bookKey,
    clearTimer,
    containerRef,
    onNext,
    onPrev,
    showAndScheduleHide,
    isDoublePage,
    isScrollMode,
    isFixedLayout,
  ]);

  // Mouse enter/leave handlers for toolbar area
  const handleMouseEnter = useCallback(() => {
    isHoveringRef.current = true;
    clearTimer();
    setIsVisible(true);
  }, [clearTimer]);

  const handleMouseLeave = useCallback(() => {
    isHoveringRef.current = false;
    hideAfterDelay();
  }, [hideAfterDelay]);

  useEffect(() => {
    hideAfterDelay();
    return () => clearTimer();
  }, [hideAfterDelay, clearTimer]);

  useEffect(() => {
    if (keepVisible) {
      setIsVisible(true);
    } else {
      hideAfterDelay();
    }
  }, [keepVisible, hideAfterDelay]);

  return { isVisible, handleMouseEnter, handleMouseLeave };
}

// --- Main component ---
