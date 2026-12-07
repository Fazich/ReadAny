import { useLayoutEffect, useRef, useState } from "react";
import { useWordWiseStore } from "../stores/wordwise-store";
import {
  type WordDictionaryResult,
  type WordWiseDictionary,
  extractCustomWord,
  formatCustomWordWiseGloss,
  resolveWordWiseLemma,
} from "../wordwise/dictionary";

interface WordWiseSelectionOptions {
  text: string;
  dictResult: WordDictionaryResult | null;
  remoteTranslation: string | null;
  loadDictionary: () => Promise<WordWiseDictionary>;
}

export function useWordWiseSelectionAction({
  text,
  dictResult,
  remoteTranslation,
  loadDictionary,
}: WordWiseSelectionOptions) {
  const word = extractCustomWord(text);
  const dictionaryLemma = dictResult?.lemma;
  const [resolved, setResolved] = useState<{ word: string; lemma: string }>();
  const pending = useRef<Promise<string> | null>(null);
  const latestRef = useRef<{
    word: string | null;
    dictionaryLemma: string | undefined;
    gloss: string;
    detail: string;
    phonetic: string | undefined;
  } | null>(null);
  const inFlightRef = useRef<object | null>(null);

  useLayoutEffect(() => {
    if (!word || dictionaryLemma) return;
    const request = Promise.resolve()
      .then(() => loadDictionary())
      .then((dictionary) => resolveWordWiseLemma(dictionary, word))
      .catch(() => word);
    pending.current = request;
    void request.then((lemma) => {
      if (pending.current === request) setResolved({ word, lemma });
    });
    return () => {
      pending.current = null;
    };
  }, [word, dictionaryLemma, loadDictionary]);

  const lemma = dictionaryLemma ?? (resolved?.word === word ? resolved?.lemma : word) ?? null;
  const added = useWordWiseStore(
    (state) => lemma !== null && Object.prototype.hasOwnProperty.call(state.customWords, lemma),
  );
  const addCustomWord = useWordWiseStore((state) => state.addCustomWord);
  const removeCustomWord = useWordWiseStore((state) => state.removeCustomWord);
  const detail = dictResult?.detail ?? remoteTranslation?.trim() ?? "";
  const gloss = dictResult?.gloss ?? formatCustomWordWiseGloss(detail);
  const phonetic = dictResult?.phonetic;
  const status = !word || !gloss ? "hidden" : added ? "added" : "add";

  useLayoutEffect(() => {
    latestRef.current = { word, dictionaryLemma, gloss, detail, phonetic };
    return () => {
      latestRef.current = null;
    };
  }, [word, dictionaryLemma, gloss, detail, phonetic]);

  async function toggle() {
    const snapshot = latestRef.current;
    const intent = status;
    if (intent === "hidden" || !lemma || !snapshot || inFlightRef.current === snapshot) return;
    inFlightRef.current = snapshot;
    try {
      const request = pending.current;
      const key =
        dictionaryLemma ??
        (resolved?.word === word ? resolved.lemma : request ? await request : lemma);
      if (latestRef.current !== snapshot) return;
      if (intent === "added") {
        removeCustomWord(key);
      } else {
        addCustomWord({
          lemma: key,
          gloss: snapshot.gloss,
          phonetic: snapshot.phonetic,
          detail: snapshot.detail,
        });
      }
    } finally {
      if (inFlightRef.current === snapshot) inFlightRef.current = null;
    }
  }

  return { status, lemma, toggle } as const;
}
