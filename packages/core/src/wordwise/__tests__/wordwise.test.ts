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
import { View } from "../../../../foliate-js/view.js";
import type { IPlatformService } from "../../services/platform";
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
  lookupSelectionWord,
  lookupWordWise,
  lookupWordWiseCustom,
  normalizeWordKey,
  resolveWordWiseLemma,
} from "../dictionary";
import {
  getWordWiseTap,
  hideWordWiseLemma,
  injectWordWise,
  layoutWordWiseGlosses,
  removeWordWise,
  syncWordWiseStyle,
  updateWordWiseGlosses,
} from "../dom";
import { type WordWiseChapter, type WordWiseOptions, WordWiseReader } from "../reader";
import { useWordWiseAI } from "../use-wordwise-ai";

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
const makeLiveDoc = () => document.implementation.createHTMLDocument();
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
  const doc = makeDoc(`<p>${text}</p>`);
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
  const [detective, communities, cafe] = doc.querySelectorAll(".readany-wordwise");
  expect(getWordWiseTap(doc, detective, customDictionary)).toMatchObject({
    lemma: "detective",
    level: 4,
    isCustom: true,
  });
  expect(getWordWiseTap(doc, communities, customDictionary)).toMatchObject({
    lemma: "community",
    level: undefined,
    phonetic: "kəˈmjuːnəti",
    detail: "n. 社区",
    isCustom: true,
  });
  expect(getWordWiseTap(doc, cafe, customDictionary)).toMatchObject({
    lemma: "café",
    level: undefined,
    phonetic: "",
    detail: "他们在咖啡馆见面。",
    isCustom: true,
  });
  expect(originalText(locations(doc, cfi))).toBe(text.slice(cafeStart, cafeEnd));
  expect(cfiFrom(locations(doc, cfi))).toBe(cfi);
  const cafeText = required(cafe.firstChild);
  const selected = doc.createRange();
  selected.selectNodeContents(cafeText);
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

it("injects minimal semantic markup, updates and hides hints, and restores the original DOM", () => {
  const doc = makeDoc(
    "<p>We pursued a <em>detective</em>. We pursue answers.</p><pre>pursue</pre>",
  );
  const original = doc.body.innerHTML;
  const [first] = injectWordWise(doc, dictionary, 5, [], 2.5);
  const ruby = required(doc.querySelector(".readany-wordwise"));
  expect(ruby.tagName.toLowerCase()).toBe("span");
  expect(ruby.childNodes).toHaveLength(2);
  expect(ruby.querySelector(".readany-wordwise-rt")?.children).toHaveLength(0);
  expect(ruby.querySelector(".readany-wordwise-rt")?.getAttribute("aria-hidden")).toBe("true");
  expect(ruby.querySelector(".readany-wordwise-rt")?.textContent).toBe("");
  expect(ruby.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).toBeTruthy();
  expect(doc.body.textContent).toBe("We pursued a detective. We pursue answers.pursue");
  expect(doc.querySelectorAll("ruby, rt")).toHaveLength(0);
  expect(getWordWiseTap(doc, ruby, dictionary)).toMatchObject({
    word: "pursued",
    lemma: "pursue",
    sentence: "We pursued a detective.",
  });
  const override = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  override.id = "readany-reader-override-style";
  doc.head.appendChild(override);
  syncWordWiseStyle(doc, 2.6);
  expect(doc.head.lastElementChild?.id).toBe("readany-wordwise-style");
  expect(doc.head.lastElementChild?.textContent).toContain("--ww-reader-line-height: 2.6");
  updateWordWiseGlosses(doc, { [first.id]: "继续追寻" });
  expect(ruby.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).toBe(
    "继续追寻",
  );
  expect(getWordWiseTap(doc, ruby, dictionary)?.aiGloss).toBe("继续追寻");
  hideWordWiseLemma(doc, "pursue");
  expect(doc.querySelectorAll(".readany-wordwise")).toHaveLength(1);
  removeWordWise(doc);
  expect(doc.body.innerHTML).toBe(original);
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
  const pursued = required(p.querySelector('.readany-wordwise[data-ww-lemma="pursue"]'));
  const rangeInRuby = doc.createRange();
  rangeInRuby.setStart(required(pursued.firstChild), 1);
  rangeInRuby.setEnd(
    required(p.querySelectorAll('.readany-wordwise[data-ww-lemma="detective"]')[1].firstChild),
    5,
  );
  expect(cfiFrom(rangeInRuby)).toBe(cfi);
  rangeInRuby.setStart(pursued, 0);
  rangeInRuby.setEnd(pursued, 2);
  expect(cfiFrom(rangeInRuby)).toBe(boundaryCfi);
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
  const first = makeLiveDoc();
  const adjacent = makeLiveDoc();
  first.body.innerHTML = "<p>They pursue their goal.</p>";
  adjacent.body.innerHTML = "<p>The detective stopped.</p>";
  reader.load(0, first);
  reader.load(1, adjacent);
  expect(chapters).toEqual([]);
  reader.relocate(1);
  release();
  await vi.waitFor(() => expect(chapters).toHaveLength(1));
  expect(chapters[0].sectionIndex).toBe(1);
  expect(first.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).toBe(
    "追求; 寻求",
  );
  reader.relocate(0);
  await vi.waitFor(() => expect(chapters).toHaveLength(2));
  expect(chapters[1].sectionIndex).toBe(0);
  reader.apply(chapters[0], { "0": "无效的释义" });
  expect(adjacent.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).not.toBe(
    "无效的释义",
  );
  reader.apply(chapters[1], { "0": "努力追寻" });
  expect(first.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).toBe(
    "努力追寻",
  );
  reader.configure({
    enabled: true,
    hintLevel: 4,
    knownWords: [],
    aiRefineEnabled: true,
    dictionaryUrl: "https://example.test/wordwise.bin",
  });
  await vi.waitFor(() => expect(chapters).toHaveLength(3));
  reader.apply(chapters[1], { "0": "前一次释义" });
  expect(first.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).toBe(
    "追求; 寻求",
  );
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

function rubyFor(doc: Document, lemma: string) {
  return doc.querySelector(`.readany-wordwise[data-ww-lemma="${lemma}"]`);
}

it("reinjects changes to saved words and restores a masked hyphenated subword after removal", async () => {
  stubCustomDictionary();
  const doc = makeLiveDoc();
  doc.body.innerHTML = "<p>She was self‑conscious and conscious of the café's name.</p>";
  const mutate = vi.fn();
  const reader = new WordWiseReader("custom-words", vi.fn(), (_doc, _index, change) => {
    mutate();
    return change();
  });
  const options: WordWiseOptions = {
    enabled: true,
    hintLevel: 4,
    knownWords: [],
    aiRefineEnabled: false,
    dictionaryUrl: "https://example.test/custom-words.bin",
  };
  const surfaces = (lemma: string) =>
    Array.from(doc.querySelectorAll(`[data-ww-lemma="${lemma}"]`), (node) => node.textContent);
  reader.configure(options);
  reader.load(0, doc);
  await vi.waitFor(() => expect(surfaces("conscious")).toEqual(["conscious", "conscious"]));

  const customWords = {
    "self-conscious": customWord("self-conscious", "不自在"),
    café: customWord("café", "咖啡馆"),
  };
  reader.configure({ ...options, customWords });
  await vi.waitFor(() => expect(surfaces("self-conscious")).toEqual(["self‑conscious"]));
  expect(surfaces("conscious")).toEqual(["conscious"]);
  expect(surfaces("café")).toEqual(["café's"]);
  const annotation = rubyFor(doc, "self-conscious");
  mutate.mockClear();
  reader.configure({ ...options, customWords: JSON.parse(JSON.stringify(customWords)) });
  await Promise.resolve();
  expect(mutate).not.toHaveBeenCalled();
  expect(rubyFor(doc, "self-conscious")).toBe(annotation);

  const edited = { ...customWords, "self-conscious": customWord("self-conscious", "拘谨") };
  reader.configure({ ...options, customWords: edited });
  await vi.waitFor(() => {
    expect(reader.tap(doc, rubyFor(doc, "self-conscious"))?.gloss).toBe("拘谨");
  });
  reader.configure({ ...options, customWords: { café: customWords.café } });
  await vi.waitFor(() => expect(surfaces("conscious")).toEqual(["conscious", "conscious"]));
  expect(rubyFor(doc, "self-conscious")).toBeNull();
  reader.dispose();
});

it("excludes custom words from AI requests and cached glosses", async () => {
  stubCustomDictionary();
  const root = await mkdtemp(join(tmpdir(), "wordwise-custom-cache-"));
  const doc = makeLiveDoc();
  doc.body.innerHTML = "<p>They pursue a detective.</p>";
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
    expect(reader.tap(doc, rubyFor(doc, "detective"))?.aiGloss).toBe("缓存侦探");
    expect(reader.tap(doc, rubyFor(doc, "pursue"))).toMatchObject({
      gloss: "我的释义",
      aiGloss: undefined,
    });
    reader.apply(chapter, { "0": "不应覆盖" });
    expect(
      rubyFor(doc, "pursue")?.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss"),
    ).toBe("我的释义");

    reader.configure({ ...options, hintLevel: 1, customWords: saved });
    await vi.waitFor(() => expect(rubyFor(doc, "detective")).toBeNull());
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
  expect(highlight.startContainer.parentElement?.className).toBe("readany-wordwise");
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
  const doc = makeLiveDoc();
  doc.body.innerHTML = "<p>They pursue the detective and the merit of his story.</p>";
  reader.configure(options);
  reader.load(0, doc);
  reader.relocate(0);
  reader.configure({ ...options, knownWords: ["merit"] });
  finishLoading();
  const matching = (lemma: string) =>
    doc.querySelector(`.readany-wordwise[data-ww-lemma="${lemma}"]`);
  await vi.waitFor(() => expect(matching("pursue")).toBeTruthy());
  expect(matching("merit")).toBeNull();
  const notifications = activeReady.mock.calls;
  const chapter = required(notifications[notifications.length - 1]?.[0]);
  const pursue = required(matching("pursue"));
  const occurrence = required(chapter.occurrences.find(({ lemma }) => lemma === "pursue"));
  reader.apply(chapter, { [occurrence.id]: "竭力追求" });
  activeReady.mockClear();
  reader.configure({ ...options, knownWords: ["merit", "detective"] });
  expect(matching("pursue")).toBe(pursue);
  expect(pursue.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss")).toBe(
    "竭力追求",
  );
  expect(matching("detective")).toBeNull();
  await Promise.resolve();
  expect(activeReady).not.toHaveBeenCalled();
  reader.configure({ ...options, knownWords: ["merit"] });
  await vi.waitFor(() => expect(matching("detective")).toBeTruthy());
  expect(matching("pursue")).not.toBe(pursue);
  expect(
    matching("pursue")?.querySelector(".readany-wordwise-rt")?.getAttribute("data-ww-gloss"),
  ).toBe("追求; 寻求");
  reader.dispose();
});

it("handles WebKit text-node taps, hidden rubies, and glosses inside links", () => {
  const doc = makeDoc('<p>We pursue a <a href="#note">detective</a>.</p>');
  injectWordWise(doc, dictionary, 5, []);
  const normal = required(doc.querySelector('.readany-wordwise[data-ww-lemma="pursue"]'));
  const linked = required(doc.querySelector("a .readany-wordwise"));
  expect(getWordWiseTap(doc, normal.firstChild, dictionary)?.word).toBe("pursue");
  normal.setAttribute("data-ww-hidden", "");
  expect(getWordWiseTap(doc, normal.firstChild, dictionary)).toBeUndefined();
  expect(
    getWordWiseTap(doc, normal.querySelector(".readany-wordwise-rt"), dictionary),
  ).toBeUndefined();
  expect(getWordWiseTap(doc, linked.firstChild, dictionary)).toBeUndefined();
  expect(getWordWiseTap(doc, linked.querySelector(".readany-wordwise-rt"), dictionary)?.word).toBe(
    "detective",
  );
});

it("uses enough specificity to override mobile paragraph rhythm and excludes vertical writing", () => {
  const doc = makeDoc("<p>They pursue their goal.</p>");
  injectWordWise(doc, dictionary, 5, []);
  const css = required(doc.getElementById("readany-wordwise-style")?.textContent);
  const selector = ':root[data-readany-wordwise="on"]:not(.vrtl):not(.vltr)';
  expect(css).toContain(`${selector} body {`);
  expect(css).toContain(`${selector} body :is(p, div,`);
  expect(css).toContain(`${selector}:not([data-ww-column-layout]) body { padding-top:`);
  expect(css).toContain(":root[data-ww-column-layout]:not(.vrtl):not(.vltr) { padding-top:");
});

it("shortens the longer adjacent gloss before hiding a hint that cannot fit", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = required(frame.contentDocument);
  try {
    doc.body.innerHTML = "<p>pursue detective abstruse</p>";
    injectWordWise(doc, dictionary, 5, []);
    vi.spyOn(doc.documentElement, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 62, 90),
    );
    const makeRange = doc.createRange.bind(doc);
    vi.spyOn(doc, "createRange").mockImplementation(() => {
      const range = makeRange();
      Object.defineProperty(range, "getClientRects", {
        value: () => {
          const lemma = range.startContainer.parentElement?.getAttribute("data-ww-lemma");
          const left = lemma === "pursue" ? 2 : lemma === "detective" ? 26 : 46;
          return [new DOMRect(left, 20, 14, 14)];
        },
      });
      return range;
    });
    const [first, second, third] = doc.querySelectorAll(".readany-wordwise");
    const firstGloss = required(first.querySelector(".readany-wordwise-rt"));
    vi.spyOn(firstGloss, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 4, firstGloss.getAttribute("data-ww-gloss") === "追求" ? 20 : 52, 13),
    );
    vi.spyOn(
      required(second.querySelector(".readany-wordwise-rt")),
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 4, 28, 13));
    vi.spyOn(
      required(third.querySelector(".readany-wordwise-rt")),
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 4, 40, 13));
    layoutWordWiseGlosses(doc);
    expect(firstGloss.getAttribute("data-ww-gloss")).toBe("追求");
    expect(first.hasAttribute("data-ww-hidden")).toBe(false);
    expect(second.hasAttribute("data-ww-hidden")).toBe(false);
    expect(third.hasAttribute("data-ww-hidden")).toBe(true);
    expect(doc.documentElement.hasAttribute("data-ww-ready")).toBe(true);
  } finally {
    removeWordWise(doc);
    frame.remove();
  }
});

it("clamps column-2 first-line glosses below columnTop so WebKit does not slice them into column 1", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = required(frame.contentDocument);
  try {
    doc.body.innerHTML = "<p>pursue</p>";
    injectWordWise(doc, dictionary, 5, []);
    const win = required(doc.defaultView);
    vi.spyOn(win, "getComputedStyle").mockReturnValue({
      paddingLeft: "20px",
      paddingRight: "20px",
      paddingTop: "24px",
      columnGap: "40px",
      columnWidth: "400px",
    } as CSSStyleDeclaration);
    vi.spyOn(doc.documentElement, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 880, 600),
    );
    const makeRange = doc.createRange.bind(doc);
    vi.spyOn(doc, "createRange").mockImplementation(() => {
      const range = makeRange();
      Object.defineProperty(range, "getClientRects", {
        value: () => [new DOMRect(500, 30, 60, 21)],
      });
      return range;
    });
    const wrapper = required(doc.querySelector<HTMLElement>(".readany-wordwise"));
    const gloss = required(wrapper.querySelector<HTMLElement>(".readany-wordwise-rt"));
    vi.spyOn(gloss, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 12));
    layoutWordWiseGlosses(doc);
    // columnTop = 24, minTop = 25; idealTop = 30 - 3 - 12 = 15 -> clamped to 25 -> --ww-y = 25 - 0 = 25px
    expect(gloss.style.getPropertyValue("--ww-y")).toBe("25px");
    expect(wrapper.style.getPropertyValue("--ww-caret-top")).toBe("4px");
    expect(doc.documentElement.hasAttribute("data-ww-ready")).toBe(true);
  } finally {
    removeWordWise(doc);
    frame.remove();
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
