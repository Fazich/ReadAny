export type WordWiseLevel = 1 | 2 | 3 | 4 | 5;
export type WordWiseEntry = [gloss: string, level: WordWiseLevel, phonetic: string, detail: string];
export type LookupOnlyEntry = [gloss: string, phonetic: string, detail: string];

export interface WordWiseDictionary {
  v: 1;
  w: Record<string, WordWiseEntry>;
  i: Record<string, string>;
  b?: Record<string, LookupOnlyEntry>;
  bi?: Record<string, string>;
}

export interface WordDictionaryResult {
  word: string;
  lemma: string;
  gloss: string;
  phonetic: string;
  detail: string;
  level?: WordWiseLevel;
}

export interface WordWiseCustomWord {
  lemma: string;
  gloss: string;
  phonetic?: string;
  detail?: string;
  addedAt: number;
}

export interface WordWiseOccurrence {
  id: string;
  word: string;
  lemma: string;
  gloss: string;
  sentence: string;
  isCustom?: boolean;
}

export interface WordWiseTap extends Omit<WordWiseOccurrence, "id"> {
  aiGloss?: string;
  phonetic: string;
  detail: string;
  level?: WordWiseLevel;
  rect: { x: number; y: number; width: number; height: number };
}

export function isCustomOnlyWordWiseTap(tap: Pick<WordWiseTap, "isCustom" | "level">): boolean {
  return Boolean(tap.isCustom && tap.level === undefined);
}

function hasOwn(table: object, key: string) {
  return Object.prototype.hasOwnProperty.call(table, key);
}

function normalizeWordPunctuation(word: string) {
  return word
    .replace(/[’‘]/g, "'")
    .replace(/\u00ad/g, "")
    .replace(/[‐‑﹣－]/g, "-");
}

export function normalizeWordKey(word: string): string {
  return normalizeWordPunctuation(word.normalize("NFC").trim().toLowerCase());
}

function candidateForms(surface: string) {
  const base = surface.replace(/'s$/, "");
  return base === surface ? [surface] : [surface, base];
}

export function lookupWordWise(dictionary: WordWiseDictionary, word: string) {
  for (const form of candidateForms(normalizeWordKey(word))) {
    const lemma = hasOwn(dictionary.i, form) ? dictionary.i[form] : form;
    if (hasOwn(dictionary.w, lemma)) {
      return { lemma, entry: dictionary.w[lemma] };
    }
  }
}

function stripSelectionPunctuation(text: string) {
  return normalizeWordPunctuation(text).replace(
    /^[\s.,!?;:"'()[\]{}<>…“”«»‹›，。！？；：、（）［］｛｝【】《》〈〉「」『』‒–—―﹘-]+|[\s.,!?;:"'()[\]{}<>…“”«»‹›，。！？；：、（）［］｛｝【】《》〈〉「」『』‒–—―﹘-]+$/g,
    "",
  );
}

export function extractLookupWord(text: string): string | null {
  const word = stripSelectionPunctuation(text);
  return /^[A-Za-z]+(?:['-][A-Za-z]+)*$/.test(word) ? word : null;
}

export function extractCustomWord(text: string): string | null {
  const word = normalizeWordKey(stripSelectionPunctuation(text));
  return /^(?:\p{Script=Latin}\p{M}*)+(?:['-](?:\p{Script=Latin}\p{M}*)+)*$/u.test(word)
    ? word
    : null;
}

function dictionaryMetadata(dictionary: WordWiseDictionary, lemma: string) {
  if (hasOwn(dictionary.w, lemma)) {
    const [gloss, level, phonetic, detail] = dictionary.w[lemma];
    return { lemma, gloss, level, phonetic, detail };
  }
  if (dictionary.b && hasOwn(dictionary.b, lemma)) {
    const [gloss, phonetic, detail] = dictionary.b[lemma];
    return { lemma, gloss, phonetic, detail };
  }
}

function lookupDictionaryWord(dictionary: WordWiseDictionary, word: string) {
  const match = lookupWordWise(dictionary, word);
  if (match) return dictionaryMetadata(dictionary, match.lemma);
  for (const form of candidateForms(normalizeWordKey(word))) {
    const indexed =
      dictionary.bi && hasOwn(dictionary.bi, form)
        ? dictionary.bi[form]
        : hasOwn(dictionary.i, form)
          ? dictionary.i[form]
          : form;
    const entry = dictionaryMetadata(dictionary, indexed) ?? dictionaryMetadata(dictionary, form);
    if (entry) return entry;
  }
}

export function resolveWordWiseLemma(dictionary: WordWiseDictionary, word: string): string {
  return lookupDictionaryWord(dictionary, word)?.lemma ?? normalizeWordKey(word);
}

export function formatCustomWordWiseGloss(raw: string): string {
  const trimEnd = (value: string) => value.replace(/[。.!！?？]+$/, "").trimEnd();
  let gloss = trimEnd(
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "",
  );
  if (Array.from(gloss).length > 16) {
    gloss = trimEnd(
      gloss
        .split(/[;；,，、/]/)
        .map((clause) => clause.trim())
        .find(Boolean) ?? gloss,
    );
  }
  const characters = Array.from(gloss);
  return characters.length > 18 ? `${characters.slice(0, 17).join("")}…` : gloss;
}

export function lookupWordWiseCustom(
  dictionary: WordWiseDictionary,
  word: string,
  customWords: Record<string, WordWiseCustomWord>,
) {
  const match = (lemma: string) => {
    if (!hasOwn(customWords, lemma)) return;
    const { gloss, phonetic, detail } = customWords[lemma];
    const offline = dictionaryMetadata(dictionary, lemma);
    return {
      lemma,
      gloss,
      phonetic: phonetic ?? offline?.phonetic ?? "",
      detail: detail ?? offline?.detail ?? "",
      level: offline?.level,
      isCustom: true as const,
    };
  };
  const forms = candidateForms(normalizeWordKey(word));
  for (const form of forms) {
    const graded = hasOwn(dictionary.i, form) ? match(dictionary.i[form]) : undefined;
    const base =
      dictionary.bi && hasOwn(dictionary.bi, form) ? match(dictionary.bi[form]) : undefined;
    const found = graded ?? base ?? match(form);
    if (found) return found;
  }

  if (
    forms.some(
      (form) =>
        hasOwn(dictionary.i, form) ||
        hasOwn(dictionary.w, form) ||
        (dictionary.bi && hasOwn(dictionary.bi, form)) ||
        (dictionary.b && hasOwn(dictionary.b, form)),
    )
  )
    return;
  for (const form of forms) {
    const stems = [
      form.replace(/ies$/, "y"),
      form.replace(/s$/, ""),
      form.replace(/es$/, ""),
      form.replace(/([^aeiou])\1(?:ed|ing)$/, "$1"),
      form.replace(/ed$|ing$/, ""),
      form.replace(/d$/, ""),
      form.replace(/ing$/, "e"),
    ];
    for (const stem of stems) {
      const found = stem !== form ? match(stem) : undefined;
      if (found) return found;
    }
  }
}

export function canUseWordWiseDictionary(text: string, targetLang: string): string | null {
  return targetLang === "zh-CN" ? extractLookupWord(text) : null;
}

export function lookupSelectionWord(
  dictionary: WordWiseDictionary,
  text: string,
  targetLang: string,
): WordDictionaryResult | null {
  const word = canUseWordWiseDictionary(text, targetLang);
  if (!word) return null;
  const entry = lookupDictionaryWord(dictionary, word);
  return entry ? { word, ...entry } : null;
}

let dictionaries = new Map<string, Promise<WordWiseDictionary>>();
const loadedDictionaries = new Map<string, WordWiseDictionary>();

export function getLoadedWordWiseDictionary(url: string): WordWiseDictionary | undefined {
  return loadedDictionaries.get(url);
}

export function loadWordWiseDictionary(url: string): Promise<WordWiseDictionary> {
  let pending = dictionaries.get(url);
  if (!pending) {
    // The localhost port may change between reader sessions.
    dictionaries = new Map();
    loadedDictionaries.clear();
    pending = (async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Word Wise dictionary HTTP ${response.status}`);
      let json: string;
      if (typeof DecompressionStream === "function" && response.body) {
        const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
        json = await new Response(stream).text();
      } else {
        const { gunzipSync, strFromU8 } = await import("fflate");
        json = strFromU8(gunzipSync(new Uint8Array(await response.arrayBuffer())));
      }
      const dictionary = JSON.parse(json) as WordWiseDictionary;
      if (dictionary.v !== 1 || !dictionary.w || !dictionary.i)
        throw new Error("Invalid Word Wise dictionary");
      if (dictionaries.get(url) === pending) loadedDictionaries.set(url, dictionary);
      return dictionary;
    })();
    dictionaries.set(url, pending);
    void pending.catch(() => {
      if (dictionaries.get(url) === pending) dictionaries.delete(url);
    });
  }
  return pending;
}
