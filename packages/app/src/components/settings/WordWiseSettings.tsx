import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useWordWiseStore } from "@readany/core/stores/wordwise-store";
import { clearWordWiseAICache } from "@readany/core/wordwise/cache";
import type { WordWiseLevel } from "@readany/core/wordwise/dictionary";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { WordWiseVocabularyManager } from "./WordWiseVocabularyManager";

export function WordWiseSettings() {
  const { t } = useTranslation();
  const [clearing, setClearing] = useState(false);
  const { hintLevel, setHintLevel, aiRefineEnabled, setAIRefineEnabled } = useWordWiseStore();
  const level = t("reader.wordwise.level", { level: hintLevel });
  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden p-4 pt-3">
      <section className="shrink-0 rounded-lg bg-muted/60 p-3 text-sm space-y-2">
        <p className="text-xs text-muted-foreground">{t("reader.wordwise.settingsDesc")}</p>
        <div className="flex items-center gap-4">
          <span className="shrink-0 font-medium">{level}</span>
          <Slider
            aria-label={level}
            min={1}
            max={5}
            step={1}
            value={[hintLevel]}
            onValueChange={([v]) => setHintLevel(v as WordWiseLevel)}
          />
        </div>
        <p className="text-xs text-muted-foreground">{t(`reader.wordwise.level${hintLevel}`)}</p>
        <div className="flex items-center gap-3 border-t pt-2">
          <span>{t("reader.wordwise.ai")}</span>
          <Switch
            aria-label={t("reader.wordwise.ai")}
            checked={aiRefineEnabled}
            onCheckedChange={setAIRefineEnabled}
          />
          <Button
            className="ml-auto"
            variant="outline"
            size="sm"
            disabled={clearing}
            onClick={async () => {
              setClearing(true);
              try {
                await clearWordWiseAICache();
                toast.success(t("reader.wordwise.cacheCleared"));
              } catch {
                toast.error(t("reader.wordwise.cacheError"));
              } finally {
                setClearing(false);
              }
            }}
          >
            {clearing ? "…" : t("reader.wordwise.clearCache")}
          </Button>
        </div>
      </section>
      <WordWiseVocabularyManager className="min-h-0 flex-1" />
    </div>
  );
}
