import { SyncButton } from "@/components/ui/SyncButton";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { THEME_OPTIONS, THEME_PREFERENCES, useAppTheme } from "@/lib/theme";
import { toggleWindowFullscreen } from "@/lib/window-fullscreen";
import { useAnnotationStore } from "@/stores/annotation-store";
import { useAppStore } from "@/stores/app-store";
import { useNotebookStore } from "@/stores/notebook-store";
import { useReaderStore } from "@/stores/reader-store";
import type { ChapterTranslationState } from "@readany/core/hooks";
import { generateId } from "@readany/core/utils";
import {
  ArrowLeft,
  Bookmark,
  Check,
  Headphones,
  List,
  Maximize,
  MessageSquare,
  NotebookPen,
  Palette,
  Pin,
  RotateCcw,
  Search,
  Settings,
  Undo,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ChapterTranslationMenu } from "./ChapterTranslationBar";
import type { WordWiseAIStatus } from "@readany/core/wordwise/ai";
import { WordWiseMenu } from "./WordWiseMenu";
import type { TOCItem } from "./FoliateViewer";

interface ReaderToolbarProps {
  tabId: string;
  isVisible: boolean;
  wordWiseStatus: WordWiseAIStatus;
  onPrev?: () => void;
  onNext?: () => void;
  tocItems?: TOCItem[];
  onGoToChapter?: (href: string) => void;
  onToggleSearch?: () => void;
  onToggleToc?: () => void;
  onToggleSettings?: () => void;
  onToggleChat?: () => void;
  onToggleTTS?: () => void;
  chapterTranslationState: ChapterTranslationState;
  onChapterTranslationStart: (targetLang?: string) => void;
  onChapterTranslationCancel: () => void;
  onToggleOriginalVisible: () => void;
  onToggleTranslationVisible: () => void;
  onChapterTranslationReset: () => void;
  isChatOpen?: boolean;
  isTTSActive?: boolean;
  isFixedLayout?: boolean;
  fixedLayoutZoom?: number;
  fixedLayoutZoomMin?: number;
  fixedLayoutZoomMax?: number;
  fixedLayoutZoomStep?: number;
  onFixedLayoutZoomChange?: (zoom: number) => void;
  isPinned?: boolean;
  onTogglePinned?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  getPageSnippet?: () => string;
}

function ReaderThemeSwitcher({
  isVisible,
  onMouseEnter,
  onMouseLeave,
}: Pick<ReaderToolbarProps, "isVisible" | "onMouseEnter" | "onMouseLeave">) {
  const { t } = useTranslation();
  const { preference, setPreference } = useAppTheme();
  const [open, setOpen] = useState(false);
  const popoverHoveredRef = useRef(false);
  const onMouseLeaveRef = useRef(onMouseLeave);
  onMouseLeaveRef.current = onMouseLeave;
  const label = t("settings.theme");

  useEffect(() => {
    if (!isVisible) setOpen(false);
  }, [isVisible]);

  useEffect(() => {
    if (!open) return;
    return () => {
      if (popoverHoveredRef.current) {
        popoverHoveredRef.current = false;
        onMouseLeaveRef.current?.();
      }
    };
  }, [open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="h-7 w-7" title={label} aria-label={label}>
          <Palette className="h-3.5 w-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-44 p-1"
        aria-label={label}
        onMouseEnter={() => {
          popoverHoveredRef.current = true;
          onMouseEnter?.();
        }}
        onMouseLeave={() => {
          popoverHoveredRef.current = false;
          onMouseLeave?.();
        }}
      >
        {THEME_PREFERENCES.map((mode) => (
          <button
            type="button"
            key={mode}
            aria-pressed={preference === mode}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent"
            onClick={() => {
              void setPreference(mode);
              setOpen(false);
            }}
          >
            <span
              aria-hidden="true"
              className="size-3 shrink-0 rounded-full border border-foreground/35"
              style={{ background: THEME_OPTIONS[mode].swatch }}
            />
            <span className="flex-1">{t(`settings.${mode}`)}</span>
            {preference === mode && <Check aria-hidden="true" className="size-3.5" />}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function ReaderToolbar({
  tabId,
  isVisible,
  wordWiseStatus,
  onPrev: _onPrev,
  onNext: _onNext,
  tocItems: _tocItems = [],
  onGoToChapter: _onGoToChapter,
  onToggleSearch,
  onToggleToc,
  onToggleSettings,
  onToggleChat,
  onToggleTTS,
  chapterTranslationState,
  onChapterTranslationStart,
  onChapterTranslationCancel,
  onToggleOriginalVisible,
  onToggleTranslationVisible,
  onChapterTranslationReset,
  isChatOpen,
  isTTSActive,
  isFixedLayout = false,
  fixedLayoutZoom = 1,
  fixedLayoutZoomMin = 0.5,
  fixedLayoutZoomMax = 3,
  fixedLayoutZoomStep = 0.1,
  onFixedLayoutZoomChange,
  isPinned = false,
  onTogglePinned,
  onMouseEnter,
  onMouseLeave,
  getPageSnippet,
}: ReaderToolbarProps) {
  const { t } = useTranslation();
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const tab = useReaderStore((s) => s.tabs[tabId]);
  const canGoBack = useReaderStore((s) => s.canGoBack(tabId));
  const goBack = useReaderStore((s) => s.goBack);
  const { isOpen: isNotebookOpen, toggleNotebook } = useNotebookStore();

  const bookmarks = useAnnotationStore((s) => s.bookmarks);
  const addBookmark = useAnnotationStore((s) => s.addBookmark);
  const removeBookmark = useAnnotationStore((s) => s.removeBookmark);

  const currentCfi = tab?.currentCfi || "";
  const bookId = tab?.bookId || "";
  const existingBookmark = bookmarks.find((b) => b.bookId === bookId && b.cfi === currentCfi);
  const isBookmarked = !!existingBookmark;
  const fixedLayoutZoomPercent = Math.round(fixedLayoutZoom * 100);
  const canZoomOut = fixedLayoutZoom > fixedLayoutZoomMin + 0.001;
  const canZoomIn = fixedLayoutZoom < fixedLayoutZoomMax - 0.001;
  const canResetZoom = Math.abs(fixedLayoutZoom - 1) > 0.001;

  const handleToggleBookmark = () => {
    if (!currentCfi || !bookId) return;
    if (isBookmarked && existingBookmark) {
      removeBookmark(existingBookmark.id);
      toast.success(t("bookmarks.removed"));
    } else {
      const snippet = getPageSnippet?.() || "";
      const label = snippet ? snippet.slice(0, 80) : undefined;
      addBookmark({
        id: generateId(),
        bookId,
        cfi: currentCfi,
        label,
        chapterTitle: tab?.chapterTitle || undefined,
        createdAt: Date.now(),
      });
      toast.success(t("bookmarks.added"));
    }
  };

  if (!tab) return null;

  return (
    <div
      className={`absolute left-0 right-0 top-2 z-40 flex h-10 items-center justify-between bg-background/95 backdrop-blur-sm px-2 shadow-sm transition-all duration-300 ${
        isVisible
          ? "translate-y-0 opacity-100 pointer-events-auto"
          : "-translate-y-[calc(100%+0.5rem)] opacity-0 pointer-events-none"
      }`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Left: back + history back + TOC + notebook */}
      <div className="flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => setActiveTab("home")}
          title={t("common.back")}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>

        {canGoBack && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => goBack(tabId)}
                >
                  <Undo className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{t("reader.goBackToPreviousLocation")}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}

        <div className="mx-0.5 h-3.5 w-px bg-border/40" />

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={onToggleToc}
          title={t("reader.toc")}
        >
          <List className="h-3.5 w-3.5" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className={`h-7 w-7 ${isNotebookOpen ? "bg-primary/10 text-primary" : ""}`}
          onClick={toggleNotebook}
          title={t("notebook.title")}
        >
          <NotebookPen className="h-3.5 w-3.5" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className={`h-7 w-7 ${isBookmarked ? "text-primary" : ""}`}
          onClick={handleToggleBookmark}
          title={isBookmarked ? t("bookmarks.remove") : t("bookmarks.add")}
        >
          <Bookmark className={`h-3.5 w-3.5 ${isBookmarked ? "fill-current" : ""}`} />
        </Button>
      </div>

      {/* Center: chapter title */}
      <div className="absolute inset-x-0 flex justify-center pointer-events-none">
        <span className="max-w-[200px] truncate text-xs text-foreground">
          {tab.chapterTitle || t("reader.untitled")}
        </span>
      </div>

      {/* Right: translate + TTS + search + AI chat + settings */}
      <div className="flex items-center gap-0.5">
        <WordWiseMenu bookId={bookId} isFixedLayout={isFixedLayout} status={wordWiseStatus} />
        <ChapterTranslationMenu
          state={chapterTranslationState}
          onStart={onChapterTranslationStart}
          onCancel={onChapterTranslationCancel}
          onToggleOriginalVisible={onToggleOriginalVisible}
          onToggleTranslationVisible={onToggleTranslationVisible}
          onReset={onChapterTranslationReset}
        />
        <ReaderThemeSwitcher
          isVisible={isVisible}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
        />
        <SyncButton iconSize={14} className="h-7 w-7" />
        {isFixedLayout && (
          <div
            className="mx-0.5 flex h-7 items-center gap-0.5 rounded-sm border border-border/50 bg-muted/40 px-0.5"
            aria-label={t("reader.pdfZoom")}
          >
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={() => onFixedLayoutZoomChange?.(fixedLayoutZoom - fixedLayoutZoomStep)}
              disabled={!onFixedLayoutZoomChange || !canZoomOut}
              title={t("reader.zoomOut")}
              aria-label={t("reader.zoomOut")}
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <span className="w-10 text-center text-[11px] tabular-nums text-muted-foreground">
              {fixedLayoutZoomPercent}%
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={() => onFixedLayoutZoomChange?.(fixedLayoutZoom + fixedLayoutZoomStep)}
              disabled={!onFixedLayoutZoomChange || !canZoomIn}
              title={t("reader.zoomIn")}
              aria-label={t("reader.zoomIn")}
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={() => onFixedLayoutZoomChange?.(1)}
              disabled={!onFixedLayoutZoomChange || !canResetZoom}
              title={t("reader.resetZoom")}
              aria-label={t("reader.resetZoom")}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
        <Button
          variant="ghost"
          size="icon"
          className={`h-7 w-7 ${isTTSActive ? "bg-primary/10 text-primary" : ""}`}
          onClick={onToggleTTS}
          title={t("tts.title")}
        >
          <Headphones className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={onToggleSearch}
          title={t("reader.search")}
        >
          <Search className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={`h-7 w-7 ${isPinned ? "bg-primary/10 text-primary" : ""}`}
          onClick={onTogglePinned}
          title={isPinned ? t("reader.unpinToolbar") : t("reader.pinToolbar")}
        >
          <Pin className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={`h-7 w-7 ${isChatOpen ? "bg-primary/10 text-primary" : ""}`}
          onClick={onToggleChat}
          title={t("reader.askAI")}
        >
          <MessageSquare className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={async () => {
            try {
              const { getCurrentWindow } = await import("@tauri-apps/api/window");
              const win = getCurrentWindow();
              await toggleWindowFullscreen(win);
            } catch (err) {
              console.warn("[Reader] Failed to toggle fullscreen:", err);
            }
          }}
        >
          <Maximize className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onToggleSettings}>
          <Settings className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
