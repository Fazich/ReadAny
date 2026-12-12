// @vitest-environment jsdom
import { ok } from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as CFI from "../../../../foliate-js/epubcfi.js";
import "../../../../foliate-js/paginator.js";
import { View } from "../../../../foliate-js/view.js";
import { useWordWiseVocabulary } from "../../hooks/use-wordwise-vocabulary";
import type { IPlatformService } from "../../services/platform";
import { useWordWiseStore } from "../../stores/wordwise-store";
import type { AIConfig } from "../../types";
import * as wordWiseAI from "../ai";
import { parseWordWiseAIJSON, refineWordWiseChapter } from "../ai";
import { WordWiseCache } from "../cache";
import {
  type WordWiseCustomWord,
  type WordWiseDictionary,
  type WordWiseLevel,
  canUseWordWiseDictionary,
  extractCustomWord,
  extractLookupWord,
  formatCustomWordWiseGloss,
  getLoadedWordWiseDictionary,
  loadWordWiseDictionary,
  lookupSelectionWord,
  lookupWordWise,
  lookupWordWiseCustom,
  normalizeWordKey,
  resolveWordWiseLemma,
} from "../dictionary";
import {
  getWordWiseTap,
  hideWordWiseLemma,
  hitTestWordWise,
  injectWordWise,
  layoutWordWiseGlosses,
  prepareWordWiseStyle,
  removeWordWise,
  scheduleWordWiseLayout,
  syncWordWiseStyle,
  updateWordWiseGlosses,
} from "../dom";
import { type WordWiseChapter, type WordWiseOptions, WordWiseReader } from "../reader";
import { useWordWiseAI } from "../use-wordwise-ai";
import {
  filterAndSortCustomWords,
  filterAndSortKnownWords,
  getVocabularySelection,
  hasExpandableDetail,
} from "../vocabulary";

const dictionary: WordWiseDictionary = {
  v: 1,
  w: {
    abstruse: ["晦涩难懂", 1, "æbˈstruːs", "a. 晦涩难懂的"],
    torment: ["折磨; 使痛苦", 2, "ˈtɔːment", "vt. 折磨"],
    pursue: ["追求; 寻求", 3, "pəˈsjuː", "vt. 追赶，追求\nvi. 继续"],
    detective: ["侦探; 侦探的", 4, "dɪˈtektɪv", "n. 侦探"],
    decorate: ["装饰; 装修", 5, "ˈdekəreɪt", "vt. 装饰"],
  },
  i: { pursued: "pursue", pursuing: "pursue", tormented: "torment", detectives: "detective" },
};
const customDictionary: WordWiseDictionary = {
  ...dictionary,
  w: { ...dictionary.w, conscious: ["有意识的", 4, "ˈkɒnʃəs", "adj. 有意识的"] },
  b: { community: ["社区", "kəˈmjuːnəti", "n. 社区"] },
  bi: { communities: "community" },
};

function customWord(lemma: string, gloss: string, detail?: string): WordWiseCustomWord {
  return { lemma, gloss, ...(detail && { detail }), addedAt: 1 };
}

const makeDoc = (body: string) =>
  new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head/><body>${body}</body></html>`,
    "application/xhtml+xml",
  );
const liveHosts: HTMLElement[] = [];
function makeLiveDoc(body = "") {
  const host = document.createElement("div");
  const frame = document.createElement("iframe");
  host.append(frame);
  document.body.append(host);
  vi.spyOn(document.body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1800, 600));
  liveHosts.push(host);
  const doc = required(frame.contentDocument);
  doc.body.innerHTML = body;
  mockWordGeometry(doc);
  return doc;
}

function mockWordGeometry(doc: Document, width = 1800, height = 600) {
  const rect = new DOMRect(0, 0, width, height);
  const frame = required(doc.defaultView?.frameElement);
  for (const element of [frame, required(frame.parentElement), doc.documentElement, doc.body]) {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect);
  }
  for (const element of doc.querySelectorAll("p")) {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect);
  }
  const fragments = (range: Range) => {
    const { startContainer, startOffset, endOffset } = range;
    const before = createRange();
    before.selectNodeContents(doc.body);
    before.setEnd(startContainer, startOffset);
    return [new DOMRect(20 + before.toString().length * 7, 48, (endOffset - startOffset) * 7, 16)];
  };
  const createRange = doc.createRange.bind(doc);
  vi.spyOn(doc, "createRange").mockImplementation(() => {
    const range = createRange();
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => fragments(range),
    });
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => fragments(range)[0],
    });
    return range;
  });
  return frame;
}

function overlayFor(doc: Document) {
  return doc.defaultView?.frameElement?.parentElement?.querySelector(".readany-wordwise-layer");
}

function pointFor(doc: Document, word: string, fromIndex = 0) {
  const index = (doc.body.textContent ?? "").indexOf(word, fromIndex);
  return { x: 21 + index * 7, y: 55 };
}

function glossAt(doc: Document, word: string) {
  layoutWordWiseGlosses(doc);
  const point = pointFor(doc, word);
  return hitTestWordWise(doc, point)?.tap;
}

function displayedGloss(doc: Document, word: string) {
  const tap = glossAt(doc, word);
  return tap?.aiGloss ?? tap?.gloss;
}

const filter = CFI.defaultCFIFilter;
const locations = (doc: Document, cfi: string) => CFI.toRange(doc, CFI.parse(cfi), filter) as Range;
const cfiFrom = (range: Range) => CFI.fromRange(range, filter) as string;

function required<T>(value: T | null | undefined): T {
  ok(value, "Expected fixture content to exist");
  return value;
}

function originalText(range: Range) {
  const content = range.cloneContents();
  for (const node of content.querySelectorAll("rt, rp, .readany-translation")) node.remove();
  return content.textContent;
}

afterEach(() => {
  for (const host of liveHosts.splice(0)) {
    const doc = host.querySelector("iframe")?.contentDocument;
    if (doc) removeWordWise(doc);
    host.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("custom Word Wise lookup", () => {
  it.each([
    ["“café,”", "café"],
    ["cafe\u0301", "café"],
    ["L\u2019ÉTÉ", "l'été"],
    ["SELF\u2011CONSCIOUS", "self-conscious"],
    ["co\u00adoperate", "cooperate"],
    ["q\u0301", "q\u0301"],
    ["two words", null],
    ["'word1'", null],
    ["слово", null],
  ])("extracts a single Latin word from %j", (text, expected) => {
    expect(extractCustomWord(text)).toBe(expected);
    expect(extractLookupWord("café")).toBeNull();
  });

  it("trims surrounding dashes but rejects dashes inside a selection", () => {
    expect(extractCustomWord("wait—no")).toBeNull();
    expect(extractLookupWord("wait—no")).toBeNull();
    expect(extractCustomWord("—café—")).toBe("café");
  });

  it("normalizes saved keys and resolves graded, base, and unknown words", () => {
    expect(normalizeWordKey(" \u2018CAFE\u0301\u00ad\u2019 ")).toBe("'café'");
    expect(resolveWordWiseLemma(customDictionary, "PURSUED")).toBe("pursue");
    expect(resolveWordWiseLemma(customDictionary, "communities")).toBe("community");
    expect(resolveWordWiseLemma(customDictionary, "communities’s")).toBe("community");
    expect(resolveWordWiseLemma(customDictionary, "Cafe\u0301")).toBe("café");
  });

  it.each([
    [" \n 简短释义？！\n完整解释", "简短释义"],
    ["a short gloss", "a short gloss"],
    ["短释义；后面还有一段用来说明这个词的完整详细释义。", "短释义"],
    ["123456789012345678", "123456789012345678"],
    ["1234567890123456789", "12345678901234567…"],
    ["   ", ""],
  ])("formats the short gloss from %j", (raw, expected) => {
    expect(formatCustomWordWiseGloss(raw)).toBe(expected);
  });

  it("fills offline metadata while preserving the custom gloss and detail", () => {
    const words = {
      pursue: customWord("pursue", "追逐"),
      community: customWord("community", "社群", "用户保存的详释"),
    };
    expect(lookupWordWiseCustom(customDictionary, "Pursued", words)).toEqual({
      lemma: "pursue",
      gloss: "追逐",
      level: 3,
      phonetic: "pəˈsjuː",
      detail: "vt. 追赶，追求\nvi. 继续",
      isCustom: true,
    });
    expect(lookupWordWiseCustom(customDictionary, "communities", words)).toEqual({
      lemma: "community",
      gloss: "社群",
      level: undefined,
      phonetic: "kəˈmjuːnəti",
      detail: "用户保存的详释",
      isCustom: true,
    });
    expect(
      lookupWordWiseCustom(customDictionary, "communities", {
        communitie: customWord("communitie", "其他"),
      }),
    ).toBeUndefined();
  });

  it.each([
    ["HORCRUXES", "horcrux"],
    ["horcrux’s", "horcrux"],
    ["florbs", "florb"],
    ["florbed", "florb"],
    ["florbbing", "florb"],
    ["blimies", "blimy"],
    ["zorbed", "zorbe"],
    ["well‑known", "well-known"],
    ["CAFE\u0301", "café"],
  ])("matches %s to a saved dictionary miss", (word, lemma) => {
    expect(
      lookupWordWiseCustom(customDictionary, word, { [lemma]: customWord(lemma, "自定义") }),
    ).toMatchObject({ lemma, gloss: "自定义", isCustom: true });
  });

  it("uses own keys even when a word is a property of Object.prototype", () => {
    expect(lookupWordWiseCustom(customDictionary, "constructor", {})).toBeUndefined();
    expect(
      lookupWordWiseCustom(customDictionary, "constructor", {
        constructor: customWord("constructor", "构造器"),
      }),
    ).toMatchObject({ lemma: "constructor", gloss: "构造器" });
  });
});

it("injects custom words across case and level, exposes tap metadata, and preserves NFC/NFD CFIs", () => {
  const text =
    "A Detective and communities met at the Café and cafe\u0301. Remain self-aware and self-conscious.";
  const doc = makeLiveDoc(`<p>${text}</p>`);
  const original = required(doc.querySelector("p")?.firstChild);
  const cafeStart = text.indexOf("Café");
  const cafeEnd = text.indexOf("cafe\u0301") + "cafe\u0301".length;
  const range = doc.createRange();
  range.setStart(original, cafeStart);
  range.setEnd(original, cafeEnd);
  const cfi = cfiFrom(range);
  const hints = injectWordWise(doc, customDictionary, 1, [], undefined, {
    detective: customWord("detective", "侦探"),
    community: customWord("community", "社群"),
    café: customWord("café", "咖啡馆", "他们在咖啡馆见面。"),
    "self-aware": customWord("self-aware", "自知"),
  });
  expect(hints.map(({ word }) => word)).toEqual([
    "Detective",
    "communities",
    "Café",
    "cafe\u0301",
    "self-aware",
  ]);
  expect(hints.every(({ isCustom }) => isCustom)).toBe(true);
  expect(doc.body.textContent).toBe(text);
  layoutWordWiseGlosses(doc);
  expect(getWordWiseTap(doc, original, customDictionary, pointFor(doc, "Detective"))).toMatchObject(
    {
      lemma: "detective",
      level: 4,
      isCustom: true,
    },
  );
  expect(
    getWordWiseTap(doc, original, customDictionary, pointFor(doc, "communities")),
  ).toMatchObject({
    lemma: "community",
    level: undefined,
    phonetic: "kəˈmjuːnəti",
    detail: "n. 社区",
    isCustom: true,
  });
  expect(getWordWiseTap(doc, original, customDictionary, pointFor(doc, "Café"))).toMatchObject({
    lemma: "café",
    level: undefined,
    phonetic: "",
    detail: "他们在咖啡馆见面。",
    isCustom: true,
  });
  expect(originalText(locations(doc, cfi))).toBe(text.slice(cafeStart, cafeEnd));
  expect(cfiFrom(locations(doc, cfi))).toBe(cfi);
  const selected = doc.createRange();
  selected.setStart(original, cafeStart);
  selected.setEnd(original, cafeStart + "Café".length);
  const afterInjection = cfiFrom(selected);
  removeWordWise(doc);
  expect(originalText(locations(doc, afterInjection))).toBe("Café");
  expect(cfiFrom(locations(doc, afterInjection))).toBe(afterInjection);
});

it("keeps accent marks attached across text-node boundaries", () => {
  const doc = makeDoc("<p>cafe<em>\u0301</em> and café.</p>");
  const hints = injectWordWise(doc, dictionary, 5, [], undefined, {
    cafe: customWord("cafe", "无重音"),
    café: customWord("café", "咖啡馆"),
  });
  expect(hints.map(({ word }) => word)).toEqual(["café"]);
});

it("annotates a saved compound immediately before an unspaced em dash", () => {
  const doc = makeDoc("<p>She was self-conscious—never at ease.</p>");
  const hints = injectWordWise(doc, customDictionary, 1, [], undefined, {
    "self-conscious": customWord("self-conscious", "不自在"),
  });
  expect(hints).toMatchObject([
    { word: "self-conscious", lemma: "self-conscious", isCustom: true },
  ]);
});

it.each(["about—face", "about-face"])(
  "does not annotate %s as a built-in compound when an unrelated compound is saved",
  (word) => {
    const doc = makeDoc(`<p>${word}</p>`);
    const compoundDictionary: WordWiseDictionary = {
      ...dictionary,
      w: { "about-face": ["转身", 4, "", ""], face: ["脸", 4, "", ""] },
    };
    expect(injectWordWise(doc, compoundDictionary, 5, []).map((hint) => hint.word)).toEqual([
      "face",
    ]);
    const hints = injectWordWise(doc, compoundDictionary, 5, [], undefined, {
      "self-conscious": customWord("self-conscious", "不自在"),
    });
    expect(hints.map((hint) => hint.word)).toEqual(["face"]);
  },
);

it("finds the bundled samples and exchange inflections with the expected difficulty", async () => {
  const asset = await readFile(
    join(import.meta.dirname, "../../../../../assets/dicts/wordwise-en-zh.bin"),
  );
  expect(asset.length).toBeGreaterThanOrEqual(1_200_000);
  expect(asset.length).toBeLessThanOrEqual(4_000_000);
  const data = JSON.parse(gunzipSync(asset).toString()) as WordWiseDictionary;
  expect(Object.keys(data.w).length).toBe(43000);
  for (const [word, lemma, level] of [
    ["pursue", "pursue", 3],
    ["pursued", "pursue", 3],
    ["tormented", "torment", 2],
    ["fascination", "fascination", 3],
    ["riddle", "riddle", 3],
    ["detective", "detective", 4],
    ["merit", "merit", 3],
    ["insignificant", "insignificant", 3],
    ["indifferent", "indifferent", 3],
  ] as const) {
    const item = lookupWordWise(data, word);
    expect(item).toMatchObject({
      lemma,
      entry: [expect.any(String), level, expect.any(String), expect.any(String)],
    });
    expect(item?.entry.filter(Boolean)).toHaveLength(4);
  }
  expect(lookupWordWise(data, "and")).toBeUndefined();
  expect(lookupWordWise(data, "community")).toBeUndefined();
  for (const word of [
    "community",
    "communities",
    "received",
    "receive",
    "given",
    "world",
    "book",
    "about",
    "and",
    "the",
    "is",
    "was",
    "were",
    "important",
    "hello",
    "better",
    "best",
    "went",
    "children",
    "expectations",
    "gifts",
    "obligations",
    "cat",
    "dog",
    "yes",
  ]) {
    const result = lookupSelectionWord(data, word, "zh-CN");
    expect(result, word).not.toBeNull();
    expect(result?.gloss, word).toBeTruthy();
    expect(result?.detail, word).toBeTruthy();
  }
  expect(lookupSelectionWord(data, "nonexistentwordxyz", "zh-CN")).toBeNull();
  expect(lookupSelectionWord(dictionary, "constructor", "zh-CN")).toBeNull();
  expect(lookupWordWise(dictionary, "DETECTIVE’S")?.lemma).toBe("detective");
  expect(lookupWordWise(dictionary, "pur\u00adsued")?.lemma).toBe("pursue");
  expect(lookupWordWise(dictionary, "constructor")).toBeUndefined();
});

describe("selection lookup", () => {
  it.each(["“pursued,”", '  【"pur\u00adsued，"】  ', "（pursued。）"])(
    "extracts and looks up the inflection in %s",
    (text) => {
      expect(extractLookupWord(text)).toBe("pursued");
      expect(lookupSelectionWord(dictionary, text, "zh-CN")).toEqual({
        word: "pursued",
        lemma: "pursue",
        gloss: "追求; 寻求",
        phonetic: "pəˈsjuː",
        detail: "vt. 追赶，追求\nvi. 继续",
        level: 3,
      });
    },
  );

  it("preserves internal apostrophes and normalizes hyphens", () => {
    expect(lookupSelectionWord(dictionary, "‘detective’s’", "zh-CN")).toMatchObject({
      word: "detective's",
      lemma: "detective",
    });
    expect(extractLookupWord("“well‑known”")).toBe("well-known");
  });

  it.each(["two words", "Is it a sentence?", "中文", "123", "abc123", "café", "...", "one,two"])(
    "rejects %s",
    (text) => expect(extractLookupWord(text)).toBeNull(),
  );

  it.each(["en", "ja", "zh-TW"])("skips the dictionary for %s", (targetLang) => {
    expect(canUseWordWiseDictionary("pursued", targetLang)).toBeNull();
    expect(lookupSelectionWord(dictionary, "pursued", targetLang)).toBeNull();
  });

  it("returns null for a word that is missing", () => {
    expect(lookupSelectionWord(dictionary, "unlisted", "zh-CN")).toBeNull();
  });
});

it("filters cumulative levels and known words and suppresses mid-sentence names across inline elements", () => {
  const doc = makeDoc(
    "<p>Abstruse torment pursued detective decorate. They named <em>Detective</em> twice, a detective pursued it.</p><h2>DETECTIVE PURSUE</h2>",
  );
  for (const level of [1, 2, 3, 4, 5] as const) {
    const hints = injectWordWise(doc, dictionary, level, ["torment"]);
    const examples = [
      "Abstruse",
      "pursued",
      "detective",
      "decorate",
      "detective",
      "pursued",
      "DETECTIVE",
      "PURSUE",
    ];
    expect(hints.map(({ word }) => word)).toEqual(
      examples.filter((word) => required(lookupWordWise(dictionary, word)).entry[1] <= level),
    );
    expect(hints.some(({ word }) => word === "Detective")).toBe(false);
  }
});

it("renders hints outside the original DOM and preserves live text and selection", () => {
  const doc = makeLiveDoc(
    "<p>We pursued a <em>detective</em>. We pursue answers.</p><pre>pursue</pre>",
  );
  const original = doc.body.innerHTML;
  const text = required(doc.querySelector("p")?.firstChild);
  const [first] = injectWordWise(doc, dictionary, 5, [], 2.5);
  layoutWordWiseGlosses(doc);
  const overlay = required(overlayFor(doc));
  expect(overlay.getAttribute("aria-hidden")).toBe("true");
  expect(overlay.querySelectorAll(".readany-wordwise-gloss")).toHaveLength(3);
  expect(overlay.querySelectorAll(".readany-wordwise-caret")).toHaveLength(3);
  expect(doc.body.innerHTML).toBe(original);
  expect(doc.querySelector("p")?.firstChild).toBe(text);
  const point = pointFor(doc, "pursued");
  expect(getWordWiseTap(doc, text, dictionary, point)).toMatchObject({
    word: "pursued",
    lemma: "pursue",
    sentence: "We pursued a detective.",
  });
  const override = doc.createElement("style");
  override.id = "readany-reader-override-style";
  doc.head.appendChild(override);
  syncWordWiseStyle(doc, 2.6);
  expect(doc.head.lastElementChild?.id).toBe("readany-wordwise-style");
  expect(doc.head.lastElementChild?.textContent).toContain("--ww-reader-line-height: 2.6");
  updateWordWiseGlosses(doc, { [first.id]: "继续追寻" });
  layoutWordWiseGlosses(doc);
  expect(overlay.querySelector(".readany-wordwise-gloss")?.textContent).toBe("继续追寻");
  expect(getWordWiseTap(doc, text, dictionary, point)?.aiGloss).toBe("继续追寻");
  hideWordWiseLemma(doc, "pursue");
  expect(overlay.querySelectorAll(".readany-wordwise-gloss")).toHaveLength(1);
  expect(hitTestWordWise(doc, point)).toBeUndefined();
  removeWordWise(doc);
  expect(overlay.isConnected).toBe(false);
  expect(doc.body.innerHTML).toBe(original);
  expect(doc.querySelector("p")?.firstChild).toBe(text);
  expect(doc.getElementById("readany-wordwise-style")).toBeNull();
  expect(doc.documentElement.hasAttribute("data-readany-wordwise")).toBe(false);
  expect(doc.documentElement.hasAttribute("data-ww-ready")).toBe(false);
});

it("round-trips pre- and post-injection CFIs through levels 1 ↔ 5 and mark-known, across nested inline content", () => {
  const doc = makeDoc(
    '<p id="sentence">They pursued an <em>abstruse <strong>detective</strong></em> and tormented a detective.</p>',
  );
  const p = required(doc.getElementById("sentence"));
  const source = required(p.textContent);
  const input = doc.createRange();
  const first = required(p.firstChild);
  const last = required(p.lastChild);
  input.setStart(first, required(first.textContent).indexOf("pursued") + 1);
  input.setEnd(last, required(last.textContent).lastIndexOf("detective") + 5);
  const selection = input.toString();
  const cfi = cfiFrom(input);
  expect(CFI.fromRange(input)).toBe(cfi);
  const second = doc.createRange();
  second.setStart(required(p.querySelector("em")?.firstChild), 2);
  second.setEnd(required(p.querySelector("strong")?.firstChild), 3);
  const nested = cfiFrom(second);
  const nestedText = second.toString();
  const boundary = doc.createRange();
  boundary.setStart(first, required(first.textContent).indexOf("pursued"));
  boundary.setEnd(first, required(first.textContent).indexOf("pursued") + "pursued".length);
  const boundaryCfi = cfiFrom(boundary);

  const verify = () => {
    for (const [pointer, expected] of [
      [cfi, selection],
      [nested, nestedText],
      [boundaryCfi, "pursued"],
    ]) {
      const range = locations(doc, pointer);
      expect(originalText(range)).toBe(expected);
      expect(cfiFrom(range)).toBe(pointer);
    }
  };
  for (const level of [1, 5, 1, 5] as WordWiseLevel[]) {
    injectWordWise(doc, dictionary, level, []);
    verify();
  }
  expect(input.startContainer).toBe(first);
  expect(input.endContainer).toBe(last);
  expect(cfiFrom(input)).toBe(cfi);
  expect(cfiFrom(boundary)).toBe(boundaryCfi);
  hideWordWiseLemma(doc, "pursue");
  verify();
  removeWordWise(doc);
  verify();
  expect(p.textContent).toBe(source);
  expect(locations(doc, cfi).toString()).toBe(selection);
});

it("skips nested processing wrappers and rejects translation and ruby readings in both CFI directions", () => {
  const doc = makeDoc("<p>intro word <em>here</em>.</p>");
  const range = doc.createRange();
  range.setStart(required(doc.querySelector("p")?.firstChild), 7);
  range.setEnd(required(doc.querySelector("em")?.firstChild), 3);
  const cfi = cfiFrom(range);
  const text = range.toString();
  required(doc.querySelector("p")).innerHTML =
    'intro <span data-ruby-processed="true"><span data-wordwise-processed="true"><ruby class="readany-ruby">word<rp>(</rp><rt>読み</rt><rp>)</rp></ruby></span></span> <em>here</em>.';
  doc.body.insertAdjacentHTML("afterbegin", '<p class="readany-translation">ignored</p>');
  const resolved = locations(doc, cfi);
  expect(cfiFrom(resolved)).toBe(cfi);
  expect(originalText(resolved)).toBe(text);
});

it("only requests AI for a relocated active document and ignores a stale document version", async () => {
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      await response;
      return new Response(
        await readFile(join(import.meta.dirname, "../../../../../assets/dicts/wordwise-en-zh.bin")),
      );
    }),
  );
  const chapters: WordWiseChapter[] = [];
  const reader = new WordWiseReader("book", (chapter) => {
    if (chapter) chapters.push(chapter);
  });
  reader.configure({
    enabled: true,
    hintLevel: 5,
    knownWords: [],
    aiRefineEnabled: true,
    dictionaryUrl: "https://example.test/wordwise.bin",
  });
  const first = makeLiveDoc("<p>They pursue their goal.</p>");
  const adjacent = makeLiveDoc("<p>The detective stopped.</p>");
  reader.load(0, first);
  reader.load(1, adjacent);
  expect(chapters).toEqual([]);
  reader.relocate(1);
  release();
  await vi.waitFor(() => expect(chapters).toHaveLength(1));
  expect(chapters[0].sectionIndex).toBe(1);
  expect(displayedGloss(first, "pursue")).toBe("追求; 寻求");
  reader.relocate(0);
  await vi.waitFor(() => expect(chapters).toHaveLength(2));
  expect(chapters[1].sectionIndex).toBe(0);
  reader.apply(chapters[0], { "0": "无效的释义" });
  expect(glossAt(adjacent, "detective")?.aiGloss).not.toBe("无效的释义");
  reader.apply(chapters[1], { "0": "努力追寻" });
  expect(displayedGloss(first, "pursue")).toBe("努力追寻");
  reader.configure({
    enabled: true,
    hintLevel: 4,
    knownWords: [],
    aiRefineEnabled: true,
    dictionaryUrl: "https://example.test/wordwise.bin",
  });
  await vi.waitFor(() => expect(chapters).toHaveLength(3));
  reader.apply(chapters[1], { "0": "前一次释义" });
  expect(displayedGloss(first, "pursue")).toBe("追求; 寻求");
  reader.dispose();
});

function diskPlatform(root: string) {
  return {
    getAppDataDir: async () => root,
    joinPath: async (...parts: string[]) => join(...parts),
    mkdir: async (path: string) => {
      await mkdir(path, { recursive: true });
    },
    exists: async (path: string) => Boolean(await stat(path).catch(() => null)),
    deleteFile: unlink,
    readTextFile: (path: string) => readFile(path, "utf8"),
    writeTextFile: (path: string, content: string) => writeFile(path, content),
  } as IPlatformService;
}

function stubCustomDictionary() {
  const bytes = gzipSync(JSON.stringify(customDictionary));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new Uint8Array(bytes))),
  );
}

function renderedGlosses(doc: Document) {
  layoutWordWiseGlosses(doc);
  return Array.from(
    overlayFor(doc)?.querySelectorAll(".readany-wordwise-gloss") ?? [],
    (node) => node.textContent,
  );
}

it("reinjects changes to saved words and restores a masked hyphenated subword after removal", async () => {
  stubCustomDictionary();
  const doc = makeLiveDoc("<p>She was self‑conscious and conscious of the café's name.</p>");
  const original = doc.body.innerHTML;
  const reader = new WordWiseReader("custom-words", vi.fn());
  const options: WordWiseOptions = {
    enabled: true,
    hintLevel: 4,
    knownWords: [],
    aiRefineEnabled: false,
    dictionaryUrl: "https://example.test/custom-words.bin",
  };
  reader.configure(options);
  reader.load(0, doc);
  await vi.waitFor(() => expect(renderedGlosses(doc)).toEqual(["有意识的", "有意识的"]));

  const customWords = {
    "self-conscious": customWord("self-conscious", "不自在"),
    café: customWord("café", "咖啡馆"),
  };
  reader.configure({ ...options, customWords });
  expect(renderedGlosses(doc)).toEqual(["不自在", "有意识的", "咖啡馆"]);
  expect(glossAt(doc, "self‑conscious")?.word).toBe("self‑conscious");
  expect(glossAt(doc, "café")?.word).toBe("café's");
  const overlay = overlayFor(doc);
  reader.configure({ ...options, customWords: JSON.parse(JSON.stringify(customWords)) });
  expect(overlayFor(doc)).toBe(overlay);

  const edited = { ...customWords, "self-conscious": customWord("self-conscious", "拘谨") };
  reader.configure({ ...options, customWords: edited });
  expect(reader.tap(doc, null, pointFor(doc, "self‑conscious"))).toBeUndefined();
  layoutWordWiseGlosses(doc);
  expect(reader.tap(doc, null, pointFor(doc, "self‑conscious"))?.gloss).toBe("拘谨");
  reader.configure({ ...options, customWords: { café: customWords.café } });
  expect(renderedGlosses(doc)).toEqual(["有意识的", "有意识的", "咖啡馆"]);
  reader.dispose();
  expect(doc.body.innerHTML).toBe(original);
});

it("excludes custom words from AI requests and cached glosses", async () => {
  stubCustomDictionary();
  const root = await mkdtemp(join(tmpdir(), "wordwise-custom-cache-"));
  const doc = makeLiveDoc("<p>They pursue a detective.</p>");
  const activeReady = vi.fn<(chapter: WordWiseChapter | null) => void>();
  const reader = new WordWiseReader("custom-cache", activeReady);
  const options: WordWiseOptions = {
    enabled: true,
    hintLevel: 4,
    knownWords: [],
    aiRefineEnabled: true,
    dictionaryUrl: "https://example.test/custom-cache.bin",
  };
  const activeChapters = () => activeReady.mock.calls.flatMap(([chapter]) => chapter ?? []);
  const signal = new AbortController().signal;
  try {
    const cache = new WordWiseCache(diskPlatform(root));
    reader.configure(options);
    reader.load(0, doc);
    reader.relocate(0);
    await vi.waitFor(() => expect(activeChapters()).toHaveLength(1));
    await refineWordWiseChapter(
      activeChapters()[0],
      signal,
      vi.fn(),
      async () => ({ "0": "缓存追求", "1": "缓存侦探" }),
      cache,
    );

    const saved = { pursue: customWord("pursue", "我的释义") };
    reader.configure({ ...options, customWords: saved });
    await vi.waitFor(() => expect(activeChapters()).toHaveLength(2));
    const chapter = activeChapters()[1];
    expect(chapter.occurrences.map(({ lemma }) => lemma)).toEqual(["detective"]);
    const request = vi.fn();
    await refineWordWiseChapter(
      chapter,
      signal,
      (glosses) => reader.apply(chapter, glosses),
      request,
      cache,
    );
    expect(request).not.toHaveBeenCalled();
    expect(glossAt(doc, "detective")?.aiGloss).toBe("缓存侦探");
    expect(glossAt(doc, "pursue")).toMatchObject({
      gloss: "我的释义",
      aiGloss: undefined,
    });
    reader.apply(chapter, { "0": "不应覆盖" });
    expect(glossAt(doc, "pursue")?.aiGloss).toBeUndefined();

    reader.configure({ ...options, hintLevel: 1, customWords: saved });
    expect(glossAt(doc, "detective")).toBeUndefined();
    expect(activeChapters()).toHaveLength(2);
  } finally {
    reader.dispose();
    await rm(root, { force: true, recursive: true });
  }
});

it("hydrates a legacy Word Wise store and persists mutually exclusive known and custom words", async () => {
  const root = await mkdtemp(join(tmpdir(), "wordwise-legacy-store-"));
  try {
    const directory = join(root, "readany-store");
    const filename = join(directory, "wordwise-store.json");
    await mkdir(directory);
    await writeFile(
      filename,
      JSON.stringify({
        bookWordWiseEnabled: { "first-book": true },
        hintLevel: 5,
        aiRefineEnabled: true,
        knownWords: ["detective"],
      }),
    );
    vi.resetModules();
    const { setPlatformService } = await import("../../services/platform");
    const { flushAllWrites } = await import("../../stores/persist");
    setPlatformService(diskPlatform(root));
    const { useWordWiseStore } = await import("../../stores/wordwise-store");
    const state = useWordWiseStore.getState;
    await vi.waitFor(() =>
      expect(state()).toMatchObject({
        _hasHydrated: true,
        bookWordWiseEnabled: { "first-book": true },
        hintLevel: 5,
        aiRefineEnabled: true,
        knownWords: ["detective"],
        customWords: {},
      }),
    );

    state().addCustomWord({ lemma: " DETECTIVE ", gloss: "侦探" });
    expect(state().knownWords).toEqual([]);
    expect(state().customWords.detective).toMatchObject({
      gloss: "侦探",
      addedAt: expect.any(Number),
    });
    state().markWordKnown("DETECTIVE");
    expect(state().customWords).toEqual({});
    expect(state().knownWords).toEqual(["detective"]);
    state().addCustomWord({ lemma: "CAFE\u0301", gloss: "咖啡馆" });
    state().addCustomWord({ lemma: "invalid", gloss: " " });
    expect(Object.keys(state().customWords)).toEqual(["café"]);
    state().removeCustomWord("CAFE\u0301");
    expect(state().customWords).toEqual({});
    state().addCustomWord({ lemma: "constructor", gloss: "构造器" });
    state().clearCustomWords();
    state().addCustomWord({ lemma: "café", gloss: "咖啡馆" });
    await flushAllWrites();
    expect(JSON.parse(await readFile(filename, "utf8"))).toMatchObject({
      knownWords: ["detective"],
      customWords: { café: { lemma: "café", gloss: "咖啡馆" } },
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

describe("Word Wise file cache", () => {
  it("serializes out-of-order batch completions, survives reload without requests, and scopes cache clears", async () => {
    const root = await mkdtemp(join(tmpdir(), "wordwise-"));
    try {
      const platform = diskPlatform(root);
      const cache = new WordWiseCache(platform);
      const long = "用于上下文缓存回归测试的中文文本".repeat(100);
      const chapter: WordWiseChapter = {
        bookId: "folder/book",
        sectionIndex: 2,
        docVersion: 1,
        occurrences: Array.from({ length: 60 }, (_, index) => ({
          id: `${index}`,
          lemma: "pursue",
          word: "pursued",
          gloss: "追求; 寻求",
          sentence: `We pursued clue ${index}.`,
        })),
      };
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const batch = (words: typeof chapter.occurrences) =>
        Object.fromEntries(words.map(({ id }) => [id, `${long}${id}`]));
      const makeChapter = (offset: number) => ({
        ...chapter,
        occurrences: chapter.occurrences.slice(offset, offset + 30),
      });
      const controller = new AbortController();
      const older = refineWordWiseChapter(
        makeChapter(0),
        controller.signal,
        vi.fn(),
        async (words) => {
          await waiting;
          return batch(words);
        },
        cache,
      );
      await refineWordWiseChapter(
        makeChapter(30),
        controller.signal,
        vi.fn(),
        async (words) => batch(words),
        cache,
      );
      release();
      await older;
      const saved = await readFile(join(root, "wordwise-cache/book-folder%2Fbook/2.json"), "utf8");
      expect(Buffer.byteLength(saved)).toBeGreaterThan(2048);
      expect(Object.keys(JSON.parse(saved))).toHaveLength(60);
      await Promise.all([
        cache.merge(chapter.bookId, 2, { concurrentA: "甲" }),
        cache.merge(chapter.bookId, 2, { concurrentB: "乙" }),
      ]);
      const reloaded = new WordWiseCache(platform);
      expect(await reloaded.read(chapter.bookId, 2)).toMatchObject({
        concurrentA: "甲",
        concurrentB: "乙",
      });
      const request = vi.fn();
      const apply = vi.fn();
      await refineWordWiseChapter(chapter, controller.signal, apply, request, reloaded);
      expect(request).not.toHaveBeenCalled();
      expect(apply).toHaveBeenCalledWith(batch(chapter.occurrences));
      const stale = reloaded.generation(chapter.bookId);
      await reloaded.merge("other", 2, { other: "其他" });
      await reloaded.clear(chapter.bookId);
      await reloaded.merge(chapter.bookId, 2, { stale: "过期" }, stale);
      expect(await reloaded.read(chapter.bookId, 2)).toEqual({});
      expect(await reloaded.read("other", 2)).toEqual({ other: "其他" });
      await reloaded.clear();
      expect(await reloaded.read("other", 2)).toEqual({});
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

it("accepts fenced or minimally malformed AI JSON and ignores invalid keys and definitions", () => {
  expect(
    parseWordWiseAIJSON(
      '说明\n```json\n{"0":"适用含义","1":"English","2":3,"9":"不要这个",}\n```',
      new Set(["0", "1", "2"]),
    ),
  ).toEqual({ "0": "适用含义" });
  expect(parseWordWiseAIJSON("unexpected", new Set(["0"]))).toEqual({});
});

it("preserves live highlights while ignoring excluded selections and unresolved CFI steps", () => {
  const doc = makeLiveDoc();
  doc.body.innerHTML =
    '<p>They pursue their goal.</p><p class="readany-translation">Excluded <em>translation</em></p>';
  const highlight = doc.createRange();
  const normalText = required(doc.querySelector("p")?.firstChild);
  highlight.setStart(normalText, 6);
  highlight.setEnd(normalText, 10);
  const rejectedSelection = doc.createRange();
  const rejectedText = required(doc.querySelector(".readany-translation em")?.firstChild);
  rejectedSelection.setStart(rejectedText, 1);
  rejectedSelection.setEnd(rejectedText, 5);
  const mixedSelection = doc.createRange();
  mixedSelection.setStart(normalText, 6);
  mixedSelection.setEnd(rejectedText, 2);
  expect(cfiFrom(rejectedSelection)).toBe("epubcfi()");
  expect(cfiFrom(mixedSelection)).toBe("epubcfi()");
  expect(CFI.toRange(doc, CFI.parse("epubcfi()"), filter, { strict: true })).toBeUndefined();

  const rootSelection = doc.createRange();
  rootSelection.setStart(doc.documentElement, 1);
  rootSelection.collapse(true);
  const redraw = vi.fn();
  const view = new View();
  view.lastLocation = { range: rootSelection };
  view.renderer = {
    getContents: () => [
      { index: 0, doc, overlayer: { ranges: () => [highlight, rejectedSelection], redraw } },
    ],
  };
  const result = view.preserveContentRanges(doc, 0, () => injectWordWise(doc, dictionary, 5, []));
  expect(result).toHaveLength(1);
  expect(highlight.toString()).toBe("ursu");
  expect(highlight.startContainer).toBe(normalText);
  expect(rejectedSelection.startContainer).toBe(rejectedText);
  expect(rejectedSelection.toString()).toBe("rans");
  expect(rootSelection.startContainer).toBe(doc.documentElement);
  expect(rootSelection.startOffset).toBe(1);
  expect(redraw).toHaveBeenCalledTimes(1);
});

it("hides newly known lemmas during a pending load or in place without restarting AI", async () => {
  let finishLoading!: () => void;
  const loading = new Promise<void>((resolve) => {
    finishLoading = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      await loading;
      return new Response(
        await readFile(join(import.meta.dirname, "../../../../../assets/dicts/wordwise-en-zh.bin")),
      );
    }),
  );
  const activeReady = vi.fn<(chapter: WordWiseChapter | null) => void>();
  const reader = new WordWiseReader("known-book", activeReady);
  const options: WordWiseOptions = {
    enabled: true,
    hintLevel: 5,
    knownWords: [],
    aiRefineEnabled: true,
    dictionaryUrl: "https://example.test/known-words.bin",
  };
  const doc = makeLiveDoc("<p>They pursue the detective and the merit of his story.</p>");
  reader.configure(options);
  reader.load(0, doc);
  reader.relocate(0);
  reader.configure({ ...options, knownWords: ["merit"] });
  finishLoading();
  await vi.waitFor(() => expect(glossAt(doc, "pursue")).toBeTruthy());
  expect(glossAt(doc, "merit")).toBeUndefined();
  const notifications = activeReady.mock.calls;
  const chapter = required(notifications[notifications.length - 1]?.[0]);
  const overlay = required(overlayFor(doc));
  const pursue = overlay.firstElementChild;
  const occurrence = required(chapter.occurrences.find(({ lemma }) => lemma === "pursue"));
  reader.apply(chapter, { [occurrence.id]: "竭力追求" });
  activeReady.mockClear();
  reader.configure({ ...options, knownWords: ["merit", "detective"] });
  expect(glossAt(doc, "pursue")?.aiGloss).toBe("竭力追求");
  expect(overlay.firstElementChild).toBe(pursue);
  expect(glossAt(doc, "detective")).toBeUndefined();
  await Promise.resolve();
  expect(activeReady).not.toHaveBeenCalled();
  reader.configure({ ...options, knownWords: ["merit"] });
  expect(glossAt(doc, "detective")).toBeTruthy();
  expect(overlayFor(doc)).not.toBe(overlay);
  expect(glossAt(doc, "pursue")?.aiGloss).toBeUndefined();
  reader.dispose();
});

it("gives gloss coordinates priority and passes word taps through links and controls", () => {
  const doc = makeLiveDoc(
    '<p>We pursue a <a href="#note">detective</a> and <button>abstruse</button>.</p>',
  );
  injectWordWise(doc, dictionary, 5, []);
  layoutWordWiseGlosses(doc);
  const normal = required(doc.querySelector("p")?.firstChild);
  const link = required(doc.querySelector("a")?.firstChild);
  const button = required(doc.querySelector("button")?.firstChild);
  const point = pointFor(doc, "pursue");
  expect(hitTestWordWise(doc, point, normal)).toMatchObject({
    hitArea: "word",
    tap: { word: "pursue" },
  });
  expect(getWordWiseTap(doc, normal, dictionary, point)?.word).toBe("pursue");
  expect(hitTestWordWise(doc, pointFor(doc, "detective"), link)).toBeUndefined();
  expect(hitTestWordWise(doc, pointFor(doc, "abstruse"), button)).toBeUndefined();
  const [, linkedGloss] = required(overlayFor(doc)).querySelectorAll<HTMLElement>(
    ".readany-wordwise-gloss",
  );
  const glossPoint = {
    x: Number.parseFloat(linkedGloss.style.left) - 2,
    y: Number.parseFloat(linkedGloss.style.top) - 3,
  };
  expect(hitTestWordWise(doc, glossPoint, link)).toMatchObject({
    hitArea: "gloss",
    tap: { word: "detective" },
  });
  hideWordWiseLemma(doc, "detective");
  expect(hitTestWordWise(doc, glossPoint, link)).toBeUndefined();
});

it("presets the reading line height only for horizontal Latin text and removes it for zero matches", () => {
  const doc = makeDoc("<p>They read.</p>");
  prepareWordWiseStyle(doc, 2.7);
  const css = required(doc.getElementById("readany-wordwise-style")?.textContent);
  const selector = ':root[data-readany-wordwise="on"]:not(.vrtl):not(.vltr)';
  expect(css).toContain(`${selector} body {`);
  expect(css).toContain(`${selector} body :is(p, div,`);
  expect(css).toContain(`${selector}:not([data-ww-column-layout]) body { padding-top:`);
  expect(css).toContain(":root[data-ww-column-layout]:not(.vrtl):not(.vltr) { padding-top:");
  expect(css).toContain("--ww-reader-line-height: 2.7");
  expect(injectWordWise(doc, dictionary, 5, [])).toEqual([]);
  expect(doc.getElementById("readany-wordwise-style")).toBeNull();
  expect(doc.documentElement.hasAttribute("data-readany-wordwise")).toBe(false);
  doc.body.textContent = "pursue";
  expect(injectWordWise(doc, dictionary, 5, [])).toHaveLength(1);
  const overlay = doc.documentElement.querySelector(".readany-wordwise-layer");
  expect(overlay?.parentElement).toBe(doc.documentElement);
  expect(doc.body.innerHTML).toBe("pursue");
  removeWordWise(doc);
  const cjk = makeDoc("<p>你好</p>");
  prepareWordWiseStyle(cjk);
  expect(cjk.getElementById("readany-wordwise-style")).toBeNull();
  doc.documentElement.classList.add("vrtl");
  doc.body.textContent = "pursue";
  prepareWordWiseStyle(doc);
  expect(injectWordWise(doc, dictionary, 5, [])).toEqual([]);
  expect(doc.getElementById("readany-wordwise-style")).toBeNull();
});

function mockRangeRects(doc: Document, fragments: (range: Range) => DOMRect[]) {
  const createRange = Object.getPrototypeOf(doc).createRange.bind(doc) as () => Range;
  const bounds = vi.fn((range: Range) => fragments(range)[0]);
  const rects = vi.fn(fragments);
  vi.spyOn(doc, "createRange").mockImplementation(() => {
    const range = createRange();
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => rects(range),
    });
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => bounds(range),
    });
    return range;
  });
  return { bounds, rects };
}

function mockLayoutFrame(doc: Document) {
  const callbacks = new Map<number, FrameRequestCallback>();
  let id = 0;
  const win = required(doc.defaultView);
  vi.spyOn(win, "requestAnimationFrame").mockImplementation((callback) => {
    callbacks.set(++id, callback);
    return id;
  });
  vi.spyOn(win, "cancelAnimationFrame").mockImplementation((frame) => {
    callbacks.delete(frame);
  });
  return () => {
    expect(callbacks.size).toBe(1);
    const [frame, callback] = required(callbacks.entries().next().value);
    callbacks.delete(frame);
    callback(0);
  };
}

it("shortens the longer adjacent gloss and hides a hint that cannot fit", () => {
  const doc = makeLiveDoc("<p>pursue detective abstruse</p>");
  vi.mocked(doc.documentElement.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 62, 90));
  mockRangeRects(doc, (range) => [
    new DOMRect(range.startOffset === 0 ? 2 : range.startOffset === 7 ? 26 : 46, 48, 14, 14),
  ]);
  injectWordWise(doc, dictionary, 5, []);
  const widths: Record<string, number> = {
    "追求; 寻求": 52,
    追求: 20,
    "侦探; 侦探的": 28,
    晦涩难懂: 40,
  };
  layoutWordWiseGlosses(doc, { measureText: (text) => widths[text] });
  expect(renderedGlosses(doc)).toEqual(["追求", "侦探; 侦探的"]);
  expect(hitTestWordWise(doc, { x: 54, y: 54 })).toBeUndefined();
  expect(doc.documentElement.hasAttribute("data-ww-ready")).toBe(true);
});

it("clamps column-two glosses and hides the caret on a split word", () => {
  const doc = makeLiveDoc("<p>pursue</p>");
  Object.assign(doc.documentElement.style, {
    padding: "24px 20px",
    columnGap: "40px",
    columnWidth: "400px",
  });
  vi.mocked(doc.documentElement.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 880, 600));
  mockRangeRects(doc, () => [new DOMRect(500, 30, 50, 21), new DOMRect(480, 60, 20, 21)]);
  injectWordWise(doc, dictionary, 5, []);
  layoutWordWiseGlosses(doc, { measureText: () => 50 });
  const overlay = required(overlayFor(doc));
  expect(overlay.querySelector<HTMLElement>(".readany-wordwise-gloss")?.style.top).toBe("25px");
  expect(overlay.querySelector<HTMLElement>(".readany-wordwise-caret")?.hidden).toBe(true);
  expect(doc.documentElement.hasAttribute("data-ww-ready")).toBe(true);
});

it("clips a long paragraph to three pages, reuses the buffer during swipes, and refills on settle", async () => {
  stubCustomDictionary();
  const dictionaryUrl = "https://example.test/layout-buffer.bin";
  await loadWordWiseDictionary(dictionaryUrl);
  const outer = document.createElement("div");
  const shadow = outer.attachShadow({ mode: "closed" });
  const container = document.createElement("div");
  const host = document.createElement("div");
  const frame = document.createElement("iframe");
  host.append(frame);
  container.append(host);
  shadow.append(container);
  document.body.append(outer);
  const doc = makeLiveDoc(`<p>${"pursue ".repeat(100)}</p>`);
  // jsdom does not create a browsing context for iframes in a shadow root.
  vi.spyOn(required(doc.defaultView), "frameElement", "get").mockReturnValue(frame);
  const block = required(doc.querySelector("p"));
  doc.documentElement.style.columnWidth = "100px";
  vi.spyOn(doc.documentElement, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 600),
  );
  const blockBounds = vi
    .spyOn(block, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 1000, 600));
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 600));
  let frameLeft = -400;
  const frameRect = () => new DOMRect(frameLeft, 0, 1000, 600);
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(frameRect);
  vi.spyOn(host, "getBoundingClientRect").mockImplementation(frameRect);
  const { bounds, rects } = mockRangeRects(doc, (range) => {
    const index = range.startOffset / 7;
    return [new DOMRect(20 + Math.floor(index / 10) * 100, 30 + (index % 10) * 35, 36, 16)];
  });
  const reader = new WordWiseReader("buffer", vi.fn());
  reader.configure({
    dictionaryUrl,
    enabled: true,
    hintLevel: 5,
    knownWords: [],
    aiRefineEnabled: false,
  });
  const runFrame = mockLayoutFrame(doc);
  try {
    reader.load(0, doc);
    runFrame();
    const overlay = required(overlayFor(doc));
    expect(shadow.getElementById("readany-wordwise-overlay-style")).toBeTruthy();
    expect(overlay.children).toHaveLength(30);
    expect(bounds.mock.calls.length).toBeGreaterThan(0);
    expect(bounds.mock.calls.length).toBeLessThanOrEqual(14);
    expect(rects).toHaveBeenCalledTimes(30);
    expect(hitTestWordWise(doc, { x: 425, y: 40 })?.hitArea).toBe("word");
    const retained = overlay.children[10];
    blockBounds.mockClear();
    rects.mockClear();
    bounds.mockClear();
    for (const next of [-415, -435, -460, -480, -500]) {
      frameLeft = next;
      container.dispatchEvent(new Event("scroll"));
      if (next === -500) reader.relocate(0);
      if (next !== -500) runFrame();
    }
    expect(rects).not.toHaveBeenCalled();
    expect(bounds).not.toHaveBeenCalled();
    expect(blockBounds).not.toHaveBeenCalled();
    // The last scroll already queued a frame. Relocate must upgrade it to a refill.
    runFrame();
    expect(rects).toHaveBeenCalledTimes(30);
    expect(blockBounds).toHaveBeenCalledTimes(1);
    expect(Array.from(overlay.children)).toContain(retained);
    reader.relocate(0);
    runFrame();
    expect(rects).toHaveBeenCalledTimes(30);
    frameLeft = 300;
    layoutWordWiseGlosses(doc);
    expect(blockBounds).toHaveBeenCalledTimes(1);
    expect(overlay.children).toHaveLength(0);
    expect(hitTestWordWise(doc, { x: 425, y: 40 })).toBeUndefined();
  } finally {
    reader.dispose();
    outer.remove();
  }
});

it.each([
  { refillBuffer: false, edge: 90 },
  { refillBuffer: true, edge: 50 },
])(
  "uses the scroll buffer with refillBuffer=$refillBuffer even without DOM offsets",
  ({ refillBuffer, edge }) => {
    const outer = document.createElement("div");
    outer.setAttribute("flow", "scrolled");
    const shadow = outer.attachShadow({ mode: "closed" });
    const container = document.createElement("div");
    const host = document.createElement("div");
    const frame = document.createElement("iframe");
    host.append(frame);
    container.append(host);
    shadow.append(container);
    document.body.append(outer);
    const doc = makeLiveDoc("<p>pursue</p>");
    vi.spyOn(required(doc.defaultView), "frameElement", "get").mockReturnValue(frame);
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    let frameTop = 0;
    const frameRect = () => new DOMRect(0, frameTop, 100, 600);
    vi.spyOn(frame, "getBoundingClientRect").mockImplementation(frameRect);
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(frameRect);
    const blockBounds = vi.mocked(required(doc.querySelector("p")).getBoundingClientRect);
    const { rects } = mockRangeRects(doc, () => [new DOMRect(20, 85, 36, 16)]);
    const runFrame = mockLayoutFrame(doc);
    try {
      injectWordWise(doc, dictionary, 5, []);
      runFrame();
      expect(rects).toHaveBeenCalledTimes(1);
      rects.mockClear();
      blockBounds.mockClear();
      for (const next of [-15, -35, -edge]) {
        frameTop = next;
        container.dispatchEvent(new Event("scroll"));
        if (refillBuffer) scheduleWordWiseLayout(doc, { refillBuffer });
        runFrame();
      }
      expect(rects).not.toHaveBeenCalled();
      expect(blockBounds).not.toHaveBeenCalled();
      frameTop = -edge - 1;
      container.dispatchEvent(new Event("scroll"));
      if (refillBuffer) scheduleWordWiseLayout(doc, { refillBuffer });
      runFrame();
      expect(rects).toHaveBeenCalledTimes(1);
      expect(blockBounds).toHaveBeenCalledTimes(1);
    } finally {
      removeWordWise(doc);
      outer.remove();
    }
  },
);

it.each([false, true])(
  "skips offscreen scroll frames with a positioned container=%s",
  (positioned) => {
    const outer = document.createElement("div");
    outer.setAttribute("flow", "scrolled");
    const shadow = outer.attachShadow({ mode: "closed" });
    const container = document.createElement("div");
    const host = document.createElement("div");
    const frame = document.createElement("iframe");
    host.append(frame);
    container.append(host);
    shadow.append(container);
    const doc = makeLiveDoc("<p>pursue</p>");
    const win = required(doc.defaultView);
    vi.spyOn(win, "frameElement", "get").mockReturnValue(frame);
    vi.spyOn(container, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(container, "offsetTop", "get").mockReturnValue(120);
    vi.spyOn(host, "offsetHeight", "get").mockReturnValue(300);
    vi.spyOn(host, "offsetParent", "get").mockReturnValue(positioned ? container : outer);
    vi.spyOn(host, "offsetTop", "get").mockReturnValue(positioned ? 1_260 : 1_380);
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    const frameBounds = vi.spyOn(frame, "getBoundingClientRect");
    mockRangeRects(doc, () => [new DOMRect(20, 85, 36, 16)]);
    const runFrame = mockLayoutFrame(doc);
    try {
      injectWordWise(doc, dictionary, 5, []);
      runFrame();
      const queueFrame = vi.mocked(win.requestAnimationFrame);
      queueFrame.mockClear();
      frameBounds.mockClear();

      for (const scrollTop of [0, 950, 1_800]) {
        container.scrollTop = scrollTop;
        container.dispatchEvent(new Event("scroll"));
      }
      expect(queueFrame).not.toHaveBeenCalled();
      expect(frameBounds).not.toHaveBeenCalled();

      container.scrollTop = 960;
      container.dispatchEvent(new Event("scroll"));
      runFrame();
      expect(frameBounds).toHaveBeenCalledOnce();

      removeWordWise(doc);
      queueFrame.mockClear();
      container.dispatchEvent(new Event("scroll"));
      expect(queueFrame).not.toHaveBeenCalled();
    } finally {
      removeWordWise(doc);
    }
  },
);

it("invalidates hidden blocks explicitly and remeasures after an image loads", async () => {
  stubCustomDictionary();
  const dictionaryUrl = "https://example.test/resource-reflow.bin";
  await loadWordWiseDictionary(dictionaryUrl);
  const reader = new WordWiseReader("reflow", vi.fn());
  reader.configure({
    dictionaryUrl,
    enabled: true,
    hintLevel: 5,
    knownWords: [],
    aiRefineEnabled: false,
  });
  const doc = makeLiveDoc("<img><p>pursue</p>");
  const paragraph = required(doc.querySelector("p"));
  const image = required(doc.querySelector("img"));
  const blockRect = vi
    .mocked(paragraph.getBoundingClientRect)
    .mockImplementation(() =>
      paragraph.style.display === "none" ? new DOMRect(20, 40, 0, 0) : new DOMRect(0, 20, 400, 200),
    );
  let wordTop = 48;
  const { rects } = mockRangeRects(doc, () => [new DOMRect(20, wordTop, 36, 16)]);
  const runFrame = mockLayoutFrame(doc);
  const word = () => reader.hitTest(doc, { x: 25, y: wordTop + 8 });
  try {
    reader.load(0, doc);
    runFrame();
    expect(word()?.hitArea).toBe("word");
    paragraph.style.display = "none";
    rects.mockClear();
    reader.invalidate(doc);
    runFrame();
    expect(rects).not.toHaveBeenCalled();
    expect(overlayFor(doc)?.children).toHaveLength(0);
    expect(word()).toBeUndefined();

    paragraph.style.display = "";
    wordTop = 100;
    image.dispatchEvent(new Event("load"));
    runFrame();
    expect(word()?.hitArea).toBe("word");
    expect(rects).toHaveBeenCalledTimes(1);

    wordTop = 160;
    blockRect.mockClear();
    image.dispatchEvent(new Event("load"));
    runFrame();
    expect(word()?.hitArea).toBe("word");
    expect(blockRect).toHaveBeenCalledTimes(1);
  } finally {
    reader.dispose();
  }
});

it("presets a cold section and injects the next section synchronously from the validated dictionary cache", async () => {
  const dictionaryUrl = "https://example.test/cold-cache.bin";
  let resolveFetch!: (response: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const reader = new WordWiseReader("cold", vi.fn());
  reader.setLineHeight(2.8);
  reader.configure({
    enabled: true,
    hintLevel: 5,
    knownWords: [],
    aiRefineEnabled: false,
    dictionaryUrl,
  });
  const first = makeLiveDoc("<p>They pursue it.</p>");
  reader.load(0, first);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(first.getElementById("readany-wordwise-style")?.textContent).toContain(
    "--ww-reader-line-height: 2.8",
  );
  expect(overlayFor(first)).toBeNull();
  resolveFetch(new Response(new Uint8Array(gzipSync(JSON.stringify(dictionary)))));
  const loaded = await loadWordWiseDictionary(dictionaryUrl);
  expect(getLoadedWordWiseDictionary(dictionaryUrl)).toBe(loaded);
  const adjacent = makeLiveDoc("<p>They pursue it.</p>");
  reader.load(1, adjacent);
  expect(overlayFor(adjacent)).toBeTruthy();
  expect(renderedGlosses(adjacent)).toEqual(["追求; 寻求"]);
  expect(fetch).toHaveBeenCalledTimes(1);
  reader.dispose();
});

it("rescans detached text before a layout cache hit and versions both automatic and explicit Ruby refreshes", async () => {
  stubCustomDictionary();
  const dictionaryUrl = "https://example.test/ruby-refresh.bin";
  await loadWordWiseDictionary(dictionaryUrl);
  const chapters: WordWiseChapter[] = [];
  const reader = new WordWiseReader("ruby", (chapter) => {
    if (chapter) chapters.push(chapter);
  });
  reader.configure({
    enabled: true,
    hintLevel: 5,
    knownWords: [],
    aiRefineEnabled: true,
    dictionaryUrl,
  });
  const doc = makeLiveDoc("<p>pursue</p>");
  reader.load(0, doc);
  reader.relocate(0);
  expect(glossAt(doc, "pursue")?.lemma).toBe("pursue");
  await vi.waitFor(() => expect(chapters).toHaveLength(1));
  const paragraph = required(doc.querySelector("p"));
  const initialText = paragraph.firstChild;
  paragraph.innerHTML = "detective<ruby>字<rt>zì</rt></ruby>abstruse";
  expect(initialText?.isConnected).toBe(false);
  layoutWordWiseGlosses(doc);
  expect(reader.hitTest(doc, pointFor(doc, "detective"))?.tap.lemma).toBe("detective");
  await vi.waitFor(() => expect(chapters).toHaveLength(2));
  expect(chapters[1].docVersion).toBeGreaterThan(chapters[0].docVersion);
  expect(chapters[1].occurrences.map(({ word }) => word)).toEqual(["detective", "abstruse"]);
  reader.apply(chapters[0], { "0": "stale" });
  expect(glossAt(doc, "detective")?.aiGloss).toBeUndefined();

  paragraph.textContent = "tormented";
  reader.refresh(doc);
  expect(glossAt(doc, "tormented")?.lemma).toBe("torment");
  await vi.waitFor(() => expect(chapters).toHaveLength(3));
  expect(chapters[2].docVersion).toBeGreaterThan(chapters[1].docVersion);
  reader.apply(chapters[1], { "0": "stale" });
  expect(glossAt(doc, "tormented")?.aiGloss).toBeUndefined();
  reader.apply(chapters[2], { "0": "语境释义" });
  expect(glossAt(doc, "tormented")?.aiGloss).toBe("语境释义");
  reader.dispose();
});

interface TestPaginator extends HTMLElement {
  containerPosition: number;
  atStart: boolean;
  atEnd: boolean;
  open(book: { sections: { load(): string }[] }): void;
  goTo(target: { index: number; anchor: number }): Promise<void>;
  scrollToAnchor(anchor: number, select?: boolean, smooth?: boolean): Promise<void>;
  render(): void;
  next(): Promise<void>;
  prev(): Promise<void>;
  snap(vx: number, vy: number, dx: number, dy: number, dt: number): void;
  destroy(): void;
}

async function openTestPaginator() {
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
    },
  );
  vi.stubGlobal("visualViewport", { scale: 1 });
  const attachShadow = HTMLElement.prototype.attachShadow;
  vi.spyOn(HTMLElement.prototype, "attachShadow").mockImplementation(function (
    this: HTMLElement,
    init,
  ) {
    return attachShadow.call(this, { ...init, mode: "open" });
  });
  const paginator = document.createElement("foliate-paginator") as TestPaginator;
  paginator.setAttribute("no-preload", "");
  paginator.setAttribute("no-background", "");
  paginator.setAttribute("flow", "paginated");
  const root = required(paginator.shadowRoot);
  const container = required(root.getElementById("container"));
  const top = required(root.getElementById("top"));
  for (const [name, value] of Object.entries({
    "--_max-inline-size": "100px",
    "--_max-column-count-spread": "1",
    "--_gap": "0%",
    "--_margin-top": "0px",
    "--_margin-bottom": "0px",
    "--_margin-left": "0px",
    "--_margin-right": "0px",
  }))
    top.style.setProperty(name, value);
  const page = new DOMRect(0, 0, 100, 150);
  vi.spyOn(paginator, "getBoundingClientRect").mockReturnValue(page);
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(page);
  mockRangeRects(document, () => [new DOMRect(0, 0, 300, 100)]);
  document.body.append(paginator);
  const chapter = "about:blank";
  paginator.open({ sections: [{ load: () => chapter }] });
  paginator.addEventListener("load", (event) => {
    const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
    Object.defineProperty(doc, "fonts", { value: { ready: Promise.resolve() } });
    vi.spyOn(doc.documentElement, "getBoundingClientRect").mockReturnValue(page);
    vi.spyOn(required(doc.querySelector("p")), "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 0, 70, 40),
    );
    const host = required(doc.defaultView?.frameElement?.parentElement);
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, Number.parseFloat(host.style.width), 150),
    );
  });
  try {
    const fixtureDocument = makeLiveDoc("<p>pursue</p>");
    const opening = paginator.goTo({ index: 0, anchor: 0 });
    await vi.waitFor(() => expect(container.querySelector("iframe")).toBeTruthy());
    const frame = required(container.querySelector("iframe"));
    vi.spyOn(frame, "contentDocument", "get").mockReturnValue(fixtureDocument);
    vi.spyOn(required(fixtureDocument.defaultView), "frameElement", "get").mockReturnValue(frame);
    frame.dispatchEvent(new Event("load"));
    await opening;
    return { paginator, container, view: required(frame.parentElement) };
  } catch (error) {
    paginator.destroy();
    paginator.remove();
    throw error;
  }
}

it("restores pagination drift while preserving page bounds and the pending touch snap", async () => {
  const { paginator, container } = await openTestPaginator();
  const scroll = () => container.dispatchEvent(new Event("scroll"));
  const touch = (type: string, screenX: number) => {
    const event = new Event(type, { cancelable: true });
    const touches = [{ screenX, screenY: 50 }];
    Object.assign(event, { touches, changedTouches: touches });
    paginator.dispatchEvent(event);
  };
  try {
    expect(paginator.atStart).toBe(true);
    await paginator.next();
    paginator.scrollBy(-30, 0);
    expect(paginator.containerPosition).toBe(70);
    scroll();
    expect(paginator.containerPosition).toBe(100);
    await paginator.next();
    expect(paginator.atEnd).toBe(true);
    paginator.scrollBy(30, 0);
    expect(paginator.containerPosition).toBe(200);
    await paginator.prev();
    paginator.scrollBy(30, 0);
    expect(paginator.containerPosition).toBe(130);
    scroll();
    expect(paginator.containerPosition).toBe(100);

    let snapFrame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      snapFrame = callback;
      return 1;
    });
    const snap = vi.spyOn(paginator, "snap").mockImplementation(() => {
      void paginator.scrollToAnchor(0.5);
    });
    paginator.setAttribute("animated", "");
    touch("touchstart", 80);
    touch("touchmove", 55);
    const dragged = paginator.containerPosition;
    expect(dragged).toBe(125);
    scroll();
    expect(paginator.containerPosition).toBe(dragged);
    touch("touchend", 55);
    scroll();
    expect(paginator.containerPosition).toBe(dragged);
    expect(snap).not.toHaveBeenCalled();
    required(snapFrame)(16);
    expect(snap).toHaveBeenCalledTimes(1);
    paginator.containerPosition = 122;
    scroll();
    expect(paginator.containerPosition).toBe(100);
  } finally {
    paginator.destroy();
    paginator.remove();
  }
});

it.each([false, true])(
  "uses the browser-clamped position at the last page (animated=%s)",
  async (animated) => {
    const { paginator, container, view } = await openTestPaginator();
    let scrollLeft = 0;
    const writeScroll = vi.fn((value: number) => {
      scrollLeft = Math.min(186, value);
    });
    Object.defineProperty(container, "scrollLeft", { get: () => scrollLeft, set: writeScroll });
    try {
      if (animated) paginator.setAttribute("animated", "");
      const turn = paginator.scrollToAnchor(1, false, animated);
      if (animated) {
        const transition = new Event("transitionend");
        Object.defineProperty(transition, "propertyName", { value: "transform" });
        view.dispatchEvent(transition);
      }
      await turn;
      expect(paginator.containerPosition).toBe(186);
      expect(paginator.atEnd).toBe(true);
      writeScroll.mockClear();
      container.dispatchEvent(new Event("scroll"));
      expect(writeScroll).not.toHaveBeenCalled();
      container.scrollLeft = 140;
      container.dispatchEvent(new Event("scroll"));
      expect(writeScroll).toHaveBeenLastCalledWith(186);
      expect(paginator.containerPosition).toBe(186);
    } finally {
      paginator.destroy();
      paginator.remove();
    }
  },
);

it("drops the old scroll expectation when switching from continuous scrolling to pagination", async () => {
  const { paginator, container } = await openTestPaginator();
  try {
    await paginator.scrollToAnchor(1);
    expect(paginator.containerPosition).toBe(200);
    paginator.setAttribute("flow", "scrolled");
    paginator.containerPosition = 67;
    container.dispatchEvent(new Event("scroll"));
    expect(paginator.containerPosition).toBe(67);
    // An event may arrive before the new paginated layout has set an anchor.
    const render = vi.spyOn(paginator, "render").mockImplementation(() => {
      container.scrollLeft = 32;
      container.dispatchEvent(new Event("scroll"));
      expect(container.scrollLeft).toBe(32);
    });
    paginator.setAttribute("flow", "paginated");
    expect(render).toHaveBeenCalledTimes(1);
    render.mockRestore();
    paginator.render();
    await paginator.scrollToAnchor(0.5);
    container.scrollLeft = 32;
    container.dispatchEvent(new Event("scroll"));
    expect(paginator.containerPosition).toBe(100);
  } finally {
    paginator.destroy();
    paginator.remove();
  }
});

it("retains recent chapters across cache reloads and safely evicts an older legacy chapter", async () => {
  const root = await mkdtemp(join(tmpdir(), "wordwise-eviction-"));
  const directory = join(root, "wordwise-cache");
  try {
    await mkdir(join(directory, "book-legacy"), { recursive: true });
    await writeFile(join(directory, "index.json"), JSON.stringify({ "book-legacy": [1, 2] }));
    await writeFile(join(directory, "book-legacy", "1.json"), JSON.stringify({ first: "甲" }));
    await writeFile(join(directory, "book-legacy", "2.json"), JSON.stringify({ second: "乙" }));
    const platform = diskPlatform(root);
    const cache = new WordWiseCache(platform, 2);
    expect(await cache.read("legacy", 1)).toEqual({ first: "甲" });
    const reloaded = new WordWiseCache(platform, 2);
    await reloaded.merge("book.*", 3, { third: "丙" });
    expect(await platform.exists(join(directory, "book-legacy", "2.json"))).toBe(false);
    expect(await reloaded.read("legacy", 1)).toEqual({ first: "甲" });
    expect(await reloaded.read("book.*", 3)).toEqual({ third: "丙" });
    expect(await platform.exists(join(directory, "book-book%2E%2A", "3.json"))).toBe(true);
    expect(await platform.exists(join(directory, "book-book.*", "3.json"))).toBe(false);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("bounds cache keys to the same leading sentence as the AI prompt", async () => {
  const root = await mkdtemp(join(tmpdir(), "wordwise-key-"));
  try {
    const cache = new WordWiseCache(diskPlatform(root));
    const prefix = "An example ".repeat(60).slice(0, 600);
    const chapter = (suffix: string): WordWiseChapter => ({
      bookId: "book",
      sectionIndex: 0,
      docVersion: 1,
      occurrences: [
        { id: "0", lemma: "pursue", word: "pursued", gloss: "追求", sentence: prefix + suffix },
      ],
    });
    const signal = new AbortController().signal;
    await refineWordWiseChapter(
      chapter("first ending"),
      signal,
      vi.fn(),
      async () => ({ "0": "竭力追求" }),
      cache,
    );
    const request = vi.fn();
    const apply = vi.fn();
    await refineWordWiseChapter(chapter("new ending"), signal, apply, request, cache);
    expect(request).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith({ "0": "竭力追求" });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("aborts superseded refinement quietly and warns for unexpected failures", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(wordWiseAI, "wordWiseAIConfigured").mockReturnValue(true);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const unexpected = new Error("Network unavailable");
  const run = vi
    .spyOn(wordWiseAI, "runWordWiseAI")
    .mockImplementationOnce(
      (_config, _chapter, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("Superseded")), { once: true });
        }),
    )
    .mockRejectedValueOnce(new DOMException("Aborted", "AbortError"))
    .mockRejectedValueOnce(unexpected);
  const root = createRoot(document.createElement("div"));
  let hook: ReturnType<typeof useWordWiseAI> | undefined;
  const apply = vi.fn();
  function Harness() {
    hook = useWordWiseAI(() => ({}) as AIConfig, apply);
    return null;
  }
  const chapter: WordWiseChapter = {
    bookId: "book",
    sectionIndex: 0,
    docVersion: 1,
    occurrences: [],
  };
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => required(hook).schedule(chapter));
    expect(required(hook).status).toBe("refining");
    const firstSignal = run.mock.calls[0][2];
    await act(async () => required(hook).schedule(null));
    expect(firstSignal.aborted).toBe(true);
    expect(required(hook).status).toBe("offline");
    await act(async () => required(hook).schedule(chapter));
    expect(warning).not.toHaveBeenCalled();
    await act(async () => required(hook).schedule(chapter));
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      "[WordWise] Failed to refine chapter hints",
      unexpected,
    );
    expect(required(hook).status).toBe("offline");
    expect(apply).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("notifies once per vocabulary batch and persists normalized changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "wordwise-batch-"));
  try {
    vi.resetModules();
    const { setPlatformService } = await import("../../services/platform");
    const { flushAllWrites } = await import("../../stores/persist");
    setPlatformService(diskPlatform(root));
    const { useWordWiseStore } = await import("../../stores/wordwise-store");
    const state = useWordWiseStore.getState;
    await vi.waitFor(() => expect(state()).toMatchObject({ _hasHydrated: true }));
    for (const lemma of ["café", "book", "tea", "tree"])
      state().addCustomWord({ lemma, gloss: "词" });
    const notify = vi.fn();
    const unsubscribe = useWordWiseStore.subscribe(notify);
    const { markWordsKnown, removeKnownWords, removeCustomWords } = state();
    markWordsKnown([" CAFE\u0301 ", "café", "BOOK", "last"]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(state().knownWords).toEqual(["café", "book", "last"]);
    expect(Object.keys(state().customWords)).toEqual(["tea", "tree"]);
    for (const action of [markWordsKnown, removeKnownWords, removeCustomWords]) {
      action([]);
      action([" ", ""]);
    }
    markWordsKnown(["book"]);
    removeKnownWords(["tea"]);
    removeCustomWords(["constructor", "book"]);
    expect(notify).toHaveBeenCalledTimes(1);
    removeCustomWords([" TEA ", "Tree", "tea"]);
    expect(notify).toHaveBeenCalledTimes(2);
    removeKnownWords(["CAFE\u0301", "BOOK"]);
    expect(notify).toHaveBeenCalledTimes(3);
    unsubscribe();
    await flushAllWrites();
    const saved = JSON.parse(
      await readFile(join(root, "readany-store", "wordwise-store.json"), "utf8"),
    );
    expect(saved.knownWords).toEqual(["last"]);
    expect(saved.customWords).toEqual({});
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("searches every vocabulary field and sorts without changing insertion order", () => {
  const a = { lemma: "apple", gloss: "fruit", detail: " orchard ", phonetic: "æpl", addedAt: 1 };
  const b = { lemma: "book", gloss: "书", addedAt: 2 };
  const c = { lemma: "café", gloss: "咖啡", addedAt: 2 };
  const entries = { café: c, apple: a, book: b };
  for (const query of ["APP", " Fruit ", "ORCH", "ÆP"])
    expect(filterAndSortCustomWords(entries, query, "recent")).toEqual([a]);
  expect(filterAndSortCustomWords(entries, "", "alpha")).toEqual([a, b, c]);
  expect(filterAndSortCustomWords(entries, "", "recent")).toEqual([b, c, a]);
  const known = ["book", "apple", "café"];
  expect(filterAndSortKnownWords(known, "", "recent")).toEqual(["café", "apple", "book"]);
  expect(filterAndSortKnownWords(known, "", "alpha")).toEqual(["apple", "book", "café"]);
  expect(filterAndSortKnownWords(known, "CAFE\u0301", "alpha")).toEqual(["café"]);
  expect(known).toEqual(["book", "apple", "café"]);
  expect(hasExpandableDetail(a)).toBe(true);
  for (const detail of [undefined, " ", " fruit "])
    expect(hasExpandableDetail({ ...a, detail })).toBe(false);
});

it("selects beyond the rendered chunk and excludes hidden words after searching", () => {
  const words = Array.from({ length: 205 }, (_, i) => String(i));
  const selected = new Set(words);
  expect(getVocabularySelection(words, selected).effectiveSelected).toHaveLength(205);
  expect(getVocabularySelection(["204"], selected)).toEqual({
    effectiveSelected: ["204"],
    allSelected: true,
  });
  expect(getVocabularySelection([], selected).allSelected).toBe(false);
});

it("applies hook batch actions only to filtered matches and resets selection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = useWordWiseStore.getState();
  const prevCustomWords = store.customWords;
  const prevKnownWords = store.knownWords;
  const seededCustomWords = Object.fromEntries(
    Array.from({ length: 205 }, (_, i) => {
      const lemma = `word-${String(i).padStart(3, "0")}`;
      return [lemma, { lemma, gloss: `释义 ${i}`, addedAt: i + 1 }];
    }),
  );
  useWordWiseStore.setState({ customWords: seededCustomWords, knownWords: [] });

  const root = createRoot(document.createElement("div"));
  let hook: ReturnType<typeof useWordWiseVocabulary> | undefined;
  function Harness() {
    hook = useWordWiseVocabulary("custom");
    return null;
  }

  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => required(hook).toggleBatch());
    await act(async () => required(hook).toggleAll());
    expect(required(hook).filtered).toHaveLength(205);
    expect(required(hook).selectedCount).toBe(205);
    expect(required(hook).allSelected).toBe(true);

    await act(async () => required(hook).setQuery("204"));
    expect(required(hook).filtered).toEqual(["word-204"]);
    expect(required(hook).selectedCount).toBe(1);
    expect(required(hook).allSelected).toBe(true);

    await act(async () => required(hook).markSelected());
    expect(useWordWiseStore.getState().knownWords).toContain("word-204");
    expect(Object.keys(useWordWiseStore.getState().customWords)).toHaveLength(204);
    expect(useWordWiseStore.getState().customWords["word-204"]).toBeUndefined();
    expect(required(hook).selectedCount).toBe(0);
    expect(required(hook).selecting).toBe(true);

    await act(async () => required(hook).setQuery(""));
    await act(async () => required(hook).toggleAll());
    await act(async () => required(hook).setQuery("203"));
    expect(required(hook).filtered).toEqual(["word-203"]);
    expect(required(hook).selectedCount).toBe(1);

    await act(async () => required(hook).removeSelected());
    expect(Object.keys(useWordWiseStore.getState().customWords)).toHaveLength(203);
    expect(useWordWiseStore.getState().customWords["word-203"]).toBeUndefined();
    expect(useWordWiseStore.getState().customWords["word-000"]).toBeDefined();
    expect(required(hook).selectedCount).toBe(0);

    await act(async () => {
      useWordWiseStore.getState().markWordKnown("keep-known");
    });
    await act(async () => required(hook).switchTab("known"));
    await act(async () => required(hook).toggleBatch());
    await act(async () => required(hook).toggleAll());
    await act(async () => required(hook).setQuery("204"));
    expect(required(hook).filtered).toEqual(["word-204"]);
    expect(required(hook).selectedCount).toBe(1);

    await act(async () => required(hook).removeSelected());
    expect(useWordWiseStore.getState().knownWords).toEqual(["keep-known"]);
    expect(required(hook).selectedCount).toBe(0);
  } finally {
    await act(async () => root.unmount());
    useWordWiseStore.setState({ customWords: prevCustomWords, knownWords: prevKnownWords });
  }
});
