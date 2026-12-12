import { useMemo, useState } from "react";
import { useWordWiseStore } from "../stores/wordwise-store";
import {
  type WordWiseSortMode,
  type WordWiseVocabularyTab,
  filterAndSortCustomWords,
  filterAndSortKnownWords,
  getVocabularySelection,
} from "../wordwise/vocabulary";

export function useWordWiseVocabulary(initialTab: WordWiseVocabularyTab = "custom") {
  const store = useWordWiseStore();
  const { customWords, knownWords } = store;
  const [tab, setTab] = useState(initialTab);
  const [sort, setSort] = useState<WordWiseSortMode>("recent");
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [expanded, setExpanded] = useState<string | null>(null);
  const custom = tab === "custom";
  const customCount = useMemo(() => Object.keys(customWords).length, [customWords]);
  const count = custom ? customCount : knownWords.length;
  const filtered = useMemo(
    () =>
      custom
        ? filterAndSortCustomWords(customWords, query, sort).map((entry) => entry.lemma)
        : filterAndSortKnownWords(knownWords, query, sort),
    [custom, customWords, knownWords, query, sort],
  );
  const { effectiveSelected, allSelected } = useMemo(
    () => getVocabularySelection(filtered, selected),
    [filtered, selected],
  );
  function reset() {
    setSelected(new Set());
    setSelecting(false);
    setExpanded(null);
  }
  function switchTab(next: WordWiseVocabularyTab) {
    if (next === tab) return;
    reset();
    setTab(next);
    setQuery("");
  }
  function toggleWord(word: string) {
    if (!selecting) {
      setExpanded(expanded === word ? null : word);
      return;
    }
    const next = new Set(selected);
    if (next.has(word)) next.delete(word);
    else next.add(word);
    setSelected(next);
  }
  function applyBatch(action: (words: string[]) => void) {
    action(effectiveSelected);
    setSelected(new Set());
    if (effectiveSelected.length === count) setSelecting(false);
  }
  return {
    custom,
    customCount,
    knownCount: knownWords.length,
    count,
    customWords,
    query,
    setQuery,
    sort,
    toggleSort: () => setSort(sort === "alpha" ? "recent" : "alpha"),
    switchTab,
    filtered,
    expanded,
    toggleWord,
    selected,
    selecting,
    allSelected,
    selectedCount: effectiveSelected.length,
    toggleBatch: () => {
      reset();
      setSelecting(!selecting);
    },
    toggleAll: () => setSelected(new Set(allSelected ? [] : filtered)),
    markKnown: store.markWordKnown,
    remove: custom ? store.removeCustomWord : store.removeKnownWord,
    markSelected: () => applyBatch(store.markWordsKnown),
    removeSelected: () => applyBatch(custom ? store.removeCustomWords : store.removeKnownWords),
    clear: () => {
      reset();
      if (custom) store.clearCustomWords();
      else store.clearKnownWords();
    },
  };
}
