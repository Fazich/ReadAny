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
  markWordKnown: (lemma: string) => void;
  removeKnownWord: (lemma: string) => void;
  clearKnownWords: () => void;
  addCustomWord: (entry: Omit<WordWiseCustomWord, "addedAt">) => void;
  removeCustomWord: (lemma: string) => void;
  clearCustomWords: () => void;
}

function withoutCustomWord(customWords: WordWiseStore["customWords"], lemma: string) {
  if (!Object.prototype.hasOwnProperty.call(customWords, lemma)) return customWords;
  const remaining = { ...customWords };
  delete remaining[lemma];
  return remaining;
}

export const useWordWiseStore = create<WordWiseStore>()(
  withPersist<WordWiseStore>(
    "wordwise-store",
    (set) => ({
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
      markWordKnown: (word) => {
        const lemma = normalizeWordKey(word);
        if (!lemma) return;
        set((state) => ({
          knownWords: state.knownWords.includes(lemma)
            ? state.knownWords
            : [...state.knownWords, lemma],
          customWords: withoutCustomWord(state.customWords, lemma),
        }));
      },
      removeKnownWord: (lemma) =>
        set((state) => ({
          knownWords: state.knownWords.filter((word) => word !== normalizeWordKey(lemma)),
        })),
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
      removeCustomWord: (lemma) =>
        set((state) => ({
          customWords: withoutCustomWord(state.customWords, normalizeWordKey(lemma)),
        })),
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
