import {
  type WordWiseCustomWord,
  type WordWiseDictionary,
  type WordWiseLevel,
  type WordWiseOccurrence,
  getLoadedWordWiseDictionary,
  loadWordWiseDictionary,
} from "./dictionary";
import {
  hideWordWiseLemma,
  hitTestWordWise,
  injectWordWise,
  invalidateWordWiseLayout,
  prepareWordWiseStyle,
  removeWordWise,
  scheduleWordWiseLayout,
  syncWordWiseStyle,
  updateWordWiseGlosses,
} from "./dom";

export interface WordWiseOptions {
  enabled: boolean;
  hintLevel: WordWiseLevel;
  knownWords: string[];
  customWords?: Record<string, WordWiseCustomWord>;
  aiRefineEnabled: boolean;
  dictionaryUrl: string;
}

export interface WordWiseChapter {
  bookId: string;
  sectionIndex: number;
  docVersion: number;
  occurrences: WordWiseOccurrence[];
}

interface Section {
  index: number;
  doc: Document;
  version: number;
  occurrences: WordWiseOccurrence[];
  ready: boolean;
}

let nextDocVersion = 0;

function sameCustomWords(
  previous: WordWiseOptions["customWords"],
  current: WordWiseOptions["customWords"],
) {
  if (previous === current) return true;
  const beforeWords = previous ?? {};
  const afterWords = current ?? {};
  const keys = Object.keys(beforeWords);
  return (
    keys.length === Object.keys(afterWords).length &&
    keys.every((key) => {
      if (!Object.prototype.hasOwnProperty.call(afterWords, key)) return false;
      const before = beforeWords[key];
      const after = afterWords[key];
      return (
        before.lemma === after.lemma &&
        before.gloss === after.gloss &&
        before.phonetic === after.phonetic &&
        before.detail === after.detail
      );
    })
  );
}

export class WordWiseReader {
  private sections = new Map<number, Section>();
  private options?: WordWiseOptions;
  private currentSectionIndex?: number;
  private requestedVersion?: number;
  private pendingNotification = false;
  private lineHeight?: number;

  constructor(
    private bookId: string,
    private onActiveReady: (chapter: WordWiseChapter | null) => void,
  ) {}

  configure(options: WordWiseOptions) {
    const previous = this.options;
    this.options = options;
    let reinject =
      !previous ||
      previous.enabled !== options.enabled ||
      previous.hintLevel !== options.hintLevel ||
      previous.dictionaryUrl !== options.dictionaryUrl ||
      !sameCustomWords(previous.customWords, options.customWords);
    if (!reinject && previous && previous.knownWords !== options.knownWords) {
      const known = new Set(options.knownWords);
      reinject = previous.knownWords.some((lemma) => !known.has(lemma));
      if (!reinject) {
        const alreadyKnown = new Set(previous.knownWords);
        for (const lemma of known) if (!alreadyKnown.has(lemma)) this.hideLemma(lemma);
      }
    }
    if (reinject || previous?.aiRefineEnabled !== options.aiRefineEnabled) {
      this.requestedVersion = undefined;
      this.onActiveReady(null);
    }
    if (reinject) {
      if (
        options.enabled &&
        options.dictionaryUrl &&
        !getLoadedWordWiseDictionary(options.dictionaryUrl)
      )
        void loadWordWiseDictionary(options.dictionaryUrl).catch(() => {});
      for (const section of this.sections.values()) void this.render(section);
    } else if (!options.aiRefineEnabled && previous?.aiRefineEnabled) {
      for (const section of this.sections.values()) {
        updateWordWiseGlosses(
          section.doc,
          Object.fromEntries(section.occurrences.map(({ id }) => [id, ""])),
        );
      }
    }
    this.notifyWhenReady();
  }

  load(sectionIndex: number, doc: Document) {
    const previous = this.sections.get(sectionIndex);
    if (previous?.doc === doc) return;
    if (previous) this.removeSection(previous);
    const section: Section = {
      index: sectionIndex,
      doc,
      version: 0,
      occurrences: [],
      ready: false,
    };
    this.sections.set(sectionIndex, section);
    void this.render(section);
  }

  relocate(sectionIndex: number, liveDocuments?: Iterable<Document>) {
    if (liveDocuments) {
      const live = new Set(liveDocuments);
      for (const [index, section] of this.sections) {
        if (live.has(section.doc) || index === sectionIndex) continue;
        // A preloader can dispatch load before attaching the new iframe to getContents().
        if (section.doc.defaultView?.frameElement?.isConnected) continue;
        this.removeSection(section);
        this.sections.delete(index);
      }
    }
    if (this.currentSectionIndex !== sectionIndex) {
      this.currentSectionIndex = sectionIndex;
      this.requestedVersion = undefined;
      this.onActiveReady(null);
    }
    for (const { doc } of this.sections.values())
      scheduleWordWiseLayout(doc, { refillBuffer: true });
    this.notifyWhenReady();
  }

  setLineHeight(lineHeight: number) {
    this.lineHeight = lineHeight;
    for (const { doc } of this.sections.values()) syncWordWiseStyle(doc, lineHeight);
  }

  invalidate(doc?: Document) {
    for (const section of this.sections.values()) {
      if (!doc || section.doc === doc) invalidateWordWiseLayout(section.doc);
    }
  }

  refresh(doc: Document) {
    const section = Array.from(this.sections.values()).find((section) => section.doc === doc);
    if (!section || !this.options?.enabled) return;
    if (this.currentSectionIndex === section.index) {
      this.requestedVersion = undefined;
      this.onActiveReady(null);
    }
    void this.render(section);
  }

  private hideLemma(lemma: string) {
    for (const section of this.sections.values()) {
      if (!section.occurrences.some((item) => item.lemma === lemma)) continue;
      hideWordWiseLemma(section.doc, lemma);
      section.occurrences = section.occurrences.filter((item) => item.lemma !== lemma);
    }
  }

  apply(
    chapter: Pick<WordWiseChapter, "bookId" | "sectionIndex" | "docVersion">,
    glosses: Record<string, string>,
  ) {
    if (
      chapter.bookId !== this.bookId ||
      chapter.sectionIndex !== this.currentSectionIndex ||
      !this.options?.aiRefineEnabled
    )
      return;
    const section = this.sections.get(chapter.sectionIndex);
    if (section?.ready && section.version === chapter.docVersion)
      updateWordWiseGlosses(section.doc, glosses);
  }

  hitTest(doc: Document, point: { x: number; y: number }, target?: EventTarget | null) {
    return hitTestWordWise(doc, point, target);
  }

  tap(doc: Document, target: EventTarget | null, point?: { x: number; y: number }) {
    return point && this.hitTest(doc, point, target)?.tap;
  }

  dispose() {
    for (const section of this.sections.values()) this.removeSection(section);
    this.sections.clear();
    this.currentSectionIndex = undefined;
    this.requestedVersion = undefined;
    this.onActiveReady(null);
  }

  private removeSection(section: Section) {
    section.version = ++nextDocVersion;
    removeWordWise(section.doc);
  }

  private async render(section: Section) {
    const options = this.options;
    const version = ++nextDocVersion;
    section.version = version;
    section.ready = false;
    if (!options?.enabled || !options.dictionaryUrl) {
      removeWordWise(section.doc);
      section.occurrences = [];
      return;
    }
    try {
      let dictionary = getLoadedWordWiseDictionary(options.dictionaryUrl);
      if (!dictionary) {
        prepareWordWiseStyle(section.doc, this.lineHeight);
        dictionary = await loadWordWiseDictionary(options.dictionaryUrl);
      }
      const current = this.options;
      if (section.version !== version || !current?.enabled) return;
      this.inject(section, dictionary, current);
      section.ready = true;
      this.notifyWhenReady();
    } catch (error) {
      if (section.version !== version) return;
      removeWordWise(section.doc);
      section.occurrences = [];
      if ((error as Error | undefined)?.name !== "AbortError")
        console.warn("[WordWise] Failed to render chapter hints", error);
    }
  }

  private inject(section: Section, dictionary: WordWiseDictionary, options: WordWiseOptions) {
    section.occurrences = injectWordWise(
      section.doc,
      dictionary,
      options.hintLevel,
      options.knownWords,
      this.lineHeight,
      options.customWords,
      (occurrences) => {
        if (!section.ready) return;
        section.occurrences = occurrences;
        section.version = ++nextDocVersion;
        if (this.currentSectionIndex === section.index) {
          this.requestedVersion = undefined;
          this.onActiveReady(null);
        }
        this.notifyWhenReady();
      },
    );
  }

  private notifyWhenReady() {
    if (this.pendingNotification) return;
    this.pendingNotification = true;
    queueMicrotask(() => {
      this.pendingNotification = false;
      const sectionIndex = this.currentSectionIndex;
      const section = sectionIndex === undefined ? undefined : this.sections.get(sectionIndex);
      if (
        sectionIndex === undefined ||
        !this.options?.enabled ||
        !this.options.aiRefineEnabled ||
        !section?.ready ||
        !section.occurrences.length ||
        this.requestedVersion === section.version
      )
        return;
      const occurrences = section.occurrences.filter((item) => !item.isCustom);
      if (!occurrences.length) return;
      this.requestedVersion = section.version;
      this.onActiveReady({
        bookId: this.bookId,
        sectionIndex,
        docVersion: section.version,
        occurrences,
      });
    });
  }
}
