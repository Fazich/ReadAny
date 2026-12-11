import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { speakEnglishWord, stopSpeakingWord } from "@/lib/tts/speak-word";
import { useTTSStore } from "@/stores/tts-store";
import {
  type WordWiseTap,
  isCustomOnlyWordWiseTap,
  normalizeWordKey,
} from "@readany/core/wordwise/dictionary";
import { Square, Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

export function WordWiseCardPopover({
  tap,
  onClose,
  onKnown,
  onAskAI,
}: { tap: WordWiseTap; onClose: () => void; onKnown: () => void; onAskAI: () => void }) {
  const { t } = useTranslation();
  const { rect } = tap;
  const [speaking, setSpeaking] = useState(false);
  // 听书会话还在（播放 / 加载 / 暂停）时禁用发音：桌面听书和单词发音共用同一个 speechSynthesis 队列。
  const ttsActive = useTTSStore((s) => s.playState !== "stopped");
  // 卡片会被原地换成另一个词（ReaderView 直接替换 tap），靠父组件的 key 触发卸载来停掉旧发音。
  useEffect(() => () => stopSpeakingWord(), []);
  const togglePronounce = () => {
    if (speaking) {
      stopSpeakingWord();
      setSpeaking(false);
      return;
    }
    setSpeaking(true);
    speakEnglishWord(
      tap.word,
      () => setSpeaking(false),
      () => {
        setSpeaking(false);
        toast.error(t("reader.wordwise.pronounceFailed"));
      },
    );
  };
  const meta = [
    tap.lemma !== normalizeWordKey(tap.word) && tap.lemma,
    tap.phonetic && `/${tap.phonetic}/`,
  ]
    .filter(Boolean)
    .join(" · ");
  const gloss = tap.aiGloss || tap.gloss;
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverAnchor asChild>
        <span
          aria-hidden="true"
          className="pointer-events-none fixed"
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        />
      </PopoverAnchor>
      <PopoverContent className="z-[130] w-80 space-y-3" sideOffset={8} aria-label={tap.word}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="font-serif text-2xl leading-none">{tap.word}</p>
            {meta && <p className="mt-1 text-xs text-muted-foreground">{meta}</p>}
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="size-8 shrink-0"
            aria-label={t("reader.wordwise.pronounce")}
            disabled={ttsActive}
            onClick={togglePronounce}
          >
            {speaking ? <Square className="text-primary" /> : <Volume2 />}
          </Button>
        </div>
        <p className="text-sm font-medium">
          {tap.aiGloss && (
            <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {t("reader.wordwise.contextual")}
            </span>
          )}
          {gloss}
        </p>
        {tap.detail && tap.detail !== gloss && (
          <p className="max-h-44 overflow-auto whitespace-pre-line border-t pt-3 text-sm leading-relaxed">
            {tap.detail}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={onKnown}>
            {t(
              isCustomOnlyWordWiseTap(tap)
                ? "reader.wordwise.removeCustom"
                : "reader.wordwise.markKnown",
            )}
          </Button>
          <Button size="sm" variant="ghost" onClick={onAskAI}>
            {t("reader.wordwise.askAI")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
