import { type WordWiseCustomWord, normalizeWordKey } from "./dictionary";

export type WordWiseVocabularyTab = "custom" | "known";
export type WordWiseSortMode = "recent" | "alpha";

export function filterAndSortCustomWords(
  customWords: Record<string, WordWiseCustomWord>,
  query: string,
  sort: WordWiseSortMode,
) {
  const needle = normalizeWordKey(query);
  return Object.values(customWords)
    .filter(
      ({ lemma, gloss, detail, phonetic }) =>
        !needle ||
        [lemma, gloss, detail, phonetic].some(
          (value) => value && normalizeWordKey(value).includes(needle),
        ),
    )
    .sort(
      (a, b) => (sort === "recent" ? b.addedAt - a.addedAt : 0) || a.lemma.localeCompare(b.lemma),
    );
}

export function filterAndSortKnownWords(
  knownWords: string[],
  query: string,
  sort: WordWiseSortMode,
) {
  const needle = normalizeWordKey(query);
  const matches = knownWords.filter((word) => !needle || normalizeWordKey(word).includes(needle));
  return sort === "recent" ? matches.reverse() : matches.sort((a, b) => a.localeCompare(b));
}

export function hasExpandableDetail(entry: Pick<WordWiseCustomWord, "gloss" | "detail">) {
  const detail = entry.detail?.trim();
  return !!detail && detail !== entry.gloss.trim();
}

export function getVocabularySelection(filtered: string[], selected: Set<string>) {
  const effectiveSelected = filtered.filter((word) => selected.has(word));
  return {
    effectiveSelected,
    allSelected: filtered.length > 0 && effectiveSelected.length === filtered.length,
  };
}
