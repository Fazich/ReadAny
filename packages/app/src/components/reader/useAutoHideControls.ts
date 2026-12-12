import { useCallback, useEffect, useRef, useState } from "react";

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
