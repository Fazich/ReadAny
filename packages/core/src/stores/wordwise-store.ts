import { create } from "zustand";
import {
  type WordWiseCustomWord,
  type WordWiseLevel,
  normalizeWordKey,
} from "../wordwise/dictionary";
import { withPersist } from "./persist";

interface WordWiseStore {
  bookWordWiseEnabled: Record<string, boolean>;
  hintLevel: WordWiseLevel;
  aiRefineEnabled: boolean;
  knownWords: string[];
  customWords: Record<string, WordWiseCustomWord>;
  setBookWordWise: (bookId: string, enabled: boolean) => void;
  setHintLevel: (level: WordWiseLevel) => void;
  setAIRefineEnabled: (enabled: boolean) => void;
  markWordsKnown: (lemmas: string[]) => void;
  removeKnownWords: (lemmas: string[]) => void;
  removeCustomWords: (lemmas: string[]) => void;
  markWordKnown: (lemma: string) => void;
  removeKnownWord: (lemma: string) => void;
  clearKnownWords: () => void;
  addCustomWord: (entry: Omit<WordWiseCustomWord, "addedAt">) => void;
  removeCustomWord: (lemma: string) => void;
  clearCustomWords: () => void;
}

function normalizedKeys(lemmas: string[]) {
  return new Set(lemmas.map(normalizeWordKey).filter(Boolean));
}

function withoutCustomWords(customWords: WordWiseStore["customWords"], keys: Set<string>) {
  let remaining = customWords;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(customWords, key)) continue;
    if (remaining === customWords) remaining = { ...customWords };
    delete remaining[key];
  }
  return remaining;
}

export const useWordWiseStore = create<WordWiseStore>()(
  withPersist<WordWiseStore>(
    "wordwise-store",
    (set, get) => ({
      bookWordWiseEnabled: {},
      hintLevel: 3,
      aiRefineEnabled: false,
      knownWords: [],
      customWords: {},
      setBookWordWise: (bookId, enabled) =>
        set((state) => ({
          bookWordWiseEnabled: { ...state.bookWordWiseEnabled, [bookId]: enabled },
        })),
      setHintLevel: (hintLevel) => set({ hintLevel }),
      setAIRefineEnabled: (aiRefineEnabled) => set({ aiRefineEnabled }),
      markWordKnown: (word) => get().markWordsKnown([word]),
      markWordsKnown: (lemmas) => {
        const keys = normalizedKeys(lemmas);
        if (!keys.size) return;
        const { knownWords, customWords } = get();
        const known = new Set(knownWords);
        const additions = Array.from(keys).filter((key) => !known.has(key));
        const remaining = withoutCustomWords(customWords, keys);
        if (!additions.length && remaining === customWords) return;
        set({
          knownWords: additions.length ? [...knownWords, ...additions] : knownWords,
          customWords: remaining,
        });
      },
      removeKnownWord: (word) => get().removeKnownWords([word]),
      removeKnownWords: (lemmas) => {
        const keys = normalizedKeys(lemmas);
        if (!keys.size) return;
        const { knownWords } = get();
        const remaining = knownWords.filter((word) => !keys.has(word));
        if (remaining.length !== knownWords.length) set({ knownWords: remaining });
      },
      clearKnownWords: () => set({ knownWords: [] }),
      addCustomWord: (entry) => {
        const lemma = normalizeWordKey(entry.lemma);
        const gloss = entry.gloss.trim();
        if (!lemma || !gloss) return;
        set((state) => ({
          customWords: {
            ...state.customWords,
            [lemma]: { ...entry, lemma, gloss, addedAt: Date.now() },
          },
          knownWords: state.knownWords.includes(lemma)
            ? state.knownWords.filter((word) => word !== lemma)
            : state.knownWords,
        }));
      },
      removeCustomWord: (word) => get().removeCustomWords([word]),
      removeCustomWords: (lemmas) => {
        const { customWords } = get();
        const remaining = withoutCustomWords(customWords, normalizedKeys(lemmas));
        if (remaining !== customWords) set({ customWords: remaining });
      },
      clearCustomWords: () => set({ customWords: {} }),
    }),
    undefined,
    (persisted) => ({
      ...persisted,
      knownWords: Array.isArray(persisted.knownWords) ? persisted.knownWords : [],
      customWords:
        persisted.customWords &&
        typeof persisted.customWords === "object" &&
        !Array.isArray(persisted.customWords)
          ? persisted.customWords
          : {},
    }),
  ),
);
