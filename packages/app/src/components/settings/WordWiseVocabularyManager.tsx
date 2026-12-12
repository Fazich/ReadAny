import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWordWiseVocabulary } from "@readany/core/hooks/use-wordwise-vocabulary";
import { cn } from "@readany/core/utils";
import { hasExpandableDetail } from "@readany/core/wordwise/vocabulary";
import { Check, ChevronDown, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function WordWiseVocabularyManager({ className }: { className?: string }) {
  const { t } = useTranslation();
  const v = useWordWiseVocabulary();
  const [confirm, setConfirm] = useState(false);
  const search = t(v.custom ? "reader.wordwise.searchCustom" : "reader.wordwise.search");
  const clear = t(v.custom ? "reader.wordwise.clearCustom" : "reader.wordwise.clearKnown");
  return (
    <section className={cn("flex flex-col overflow-hidden rounded-lg border text-sm", className)}>
      <div className="flex bg-muted p-1">
        {(["custom", "known"] as const).map((tab) => {
          const custom = tab === "custom";
          return (
            <Button
              size="sm"
              variant="ghost"
              key={tab}
              className="flex-1 aria-pressed:bg-background aria-pressed:shadow-sm"
              aria-pressed={v.custom === custom}
              onClick={() => v.switchTab(tab)}
            >
              {t(custom ? "reader.wordwise.customWords" : "reader.wordwise.known")} (
              {custom ? v.customCount : v.knownCount})
            </Button>
          );
        })}
      </div>
      <div className="flex items-center gap-1 border-b p-2">
        <Input
          type="search"
          className="h-8 min-w-0 flex-1"
          placeholder={search}
          aria-label={search}
          value={v.query}
          onChange={(e) => v.setQuery(e.target.value)}
        />
        <Button variant="outline" size="sm" onClick={v.toggleSort}>
          {t(v.sort === "recent" ? "reader.wordwise.sortRecent" : "reader.wordwise.sortAlpha")}
        </Button>
        <Button
          size="sm"
          disabled={!v.count && !v.selecting}
          variant="secondary"
          onClick={v.toggleBatch}
        >
          {t(v.selecting ? "reader.wordwise.done" : "reader.wordwise.select")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive"
          disabled={!v.count}
          title={clear}
          aria-label={clear}
          onClick={() => setConfirm(true)}
        >
          <Trash2 />
        </Button>
      </div>
      {v.selecting && (
        <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1 text-xs">
          <Button variant="ghost" size="sm" disabled={!v.filtered.length} onClick={v.toggleAll}>
            {t(v.allSelected ? "reader.wordwise.deselectAll" : "reader.wordwise.selectAll")}
          </Button>
          <span className="mr-auto">
            {t("reader.wordwise.selectedCount", { count: v.selectedCount })}
          </span>
          {v.custom && (
            <Button size="sm" disabled={!v.selectedCount} onClick={v.markSelected}>
              {t("reader.wordwise.batchMarkKnown")}
            </Button>
          )}
          <Button
            size="sm"
            variant="destructive"
            disabled={!v.selectedCount}
            onClick={v.removeSelected}
          >
            {t("reader.wordwise.batchRemove")}
          </Button>
        </div>
      )}
      <WordList key={JSON.stringify([v.custom, v.query, v.sort])} v={v} />
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogTitle>
            {t(
              v.custom
                ? "reader.wordwise.clearCustomConfirmTitle"
                : "reader.wordwise.clearKnownConfirmTitle",
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              v.custom
                ? "reader.wordwise.clearCustomConfirmDesc"
                : "reader.wordwise.clearKnownConfirmDesc",
              { count: v.count },
            )}
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                v.clear();
                setConfirm(false);
              }}
            >
              {clear}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const chunk = 100;
function WordList({ v }: { v: ReturnType<typeof useWordWiseVocabulary> }) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(chunk);
  const root = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const remaining = v.filtered.length - limit;
  useEffect(() => {
    if (remaining <= 0 || !sentinel.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setLimit((n) => n + chunk);
      },
      { root: root.current, rootMargin: "200px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [remaining]);
  return (
    <div ref={root} className="min-h-0 flex-1 divide-y overflow-y-auto">
      {!v.filtered.length && (
        <p className="p-5 text-center text-muted-foreground">
          {t(
            v.count
              ? "reader.wordwise.empty"
              : v.custom
                ? "reader.wordwise.emptyCustom"
                : "reader.wordwise.emptyKnown",
          )}
        </p>
      )}
      {v.filtered.slice(0, limit).map((word) => {
        const entry = v.custom ? v.customWords[word] : undefined;
        const expandable = entry && hasExpandableDetail(entry);
        const open = v.expanded === word;
        const body = (
          <span className="min-w-0 flex-1 break-words">
            <strong>{word}</strong> <span className="text-muted-foreground">{entry?.phonetic}</span>
            {entry && <span className="block">{entry.gloss}</span>}
            {open && expandable && (
              <span className="mt-1 block whitespace-pre-wrap text-muted-foreground">
                {entry.detail}
              </span>
            )}
          </span>
        );
        return (
          <div
            key={word}
            style={{ contentVisibility: "auto", containIntrinsicSize: "auto 60px" }}
            className="flex items-center gap-1 px-3 hover:bg-muted/50"
          >
            {v.selecting ? (
              <button
                type="button"
                className="flex w-full items-center gap-3 py-3 text-left"
                aria-pressed={v.selected.has(word)}
                onClick={() => v.toggleWord(word)}
              >
                <span className="flex size-4 shrink-0 items-center justify-center rounded border">
                  {v.selected.has(word) && <Check className="size-3" />}
                </span>
                {body}
              </button>
            ) : (
              <>
                {expandable ? (
                  <button
                    type="button"
                    aria-expanded={open}
                    title={t(open ? "reader.wordwise.hideDetail" : "reader.wordwise.showDetail")}
                    className="flex min-w-0 flex-1 items-center py-3 text-left"
                    onClick={() => v.toggleWord(word)}
                  >
                    {body}
                    <ChevronDown className={cn("size-4 shrink-0", open && "rotate-180")} />
                  </button>
                ) : (
                  <div className="min-w-0 flex-1 py-3">{body}</div>
                )}
                {entry && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-primary"
                    onClick={() => v.markKnown(word)}
                  >
                    {t("reader.wordwise.markKnown")}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => v.remove(word)}
                >
                  {t("reader.wordwise.remove")}
                </Button>
              </>
            )}
          </div>
        );
      })}
      {remaining > 0 && (
        <div ref={sentinel} className="p-2 text-center">
          <Button variant="ghost" onClick={() => setLimit((n) => n + chunk)}>
            {t("reader.wordwise.loadMore", { count: remaining })}
          </Button>
        </div>
      )}
    </div>
  );
}
