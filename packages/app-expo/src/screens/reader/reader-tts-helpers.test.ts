import { describe, expect, it } from "vitest";
import {
  areTTSSegmentListsEqual,
  dedupeTTSSegments,
  filterDistinctTTSSegments,
  getTTSLyricContext,
  mergeUniqueTTSSegments,
  normalizeExtractedTTSSegments,
  previewTTSQueue,
} from "./reader-tts-helpers";

const first = { text: " One  two ", cfi: "epubcfi(/6/2[id]!/4,/2:0[a,b],/2:7)" };
const sameStart = { text: "One\ntwo", cfi: "/6/2!/4/2:0" };
const next = { ...sameStart, cfi: "/6/2!/4/2:8" };
const blank = { text: "  ", cfi: "" };

describe("reader TTS queue", () => {
  it("compares range starts without assertions and keeps distinct offsets and text", () => {
    const changed = { ...first, text: "Three" };
    expect(dedupeTTSSegments([first, blank, sameStart, next, changed])).toEqual([first, next, changed]);
  });

  it("handles missing paths and assertions without a section separator", () => {
    const a = { text: "A", cfi: "" };
    const b = { text: "A", cfi: "/4/2" };
    expect(filterDistinctTTSSegments([a, b, next], [a], [{ ...b, cfi: "/4[id]/2" }])).toEqual([next]);
  });

  it("retains the first occurrence in playback order", () => {
    expect(mergeUniqueTTSSegments([first], [sameStart, next])).toEqual([first, next]);
    expect(mergeUniqueTTSSegments([first], [sameStart, next], "prepend")).toEqual([sameStart, next]);
  });

  it("distinguishes display equality from CFI start identity", () => {
    expect(areTTSSegmentListsEqual([first], [sameStart])).toBe(false);
    expect(areTTSSegmentListsEqual([first], [{ ...first, text: "One  two" }])).toBe(true);
  });

  it("trims extracted text and limits debug previews without changing source segments", () => {
    expect(normalizeExtractedTTSSegments([blank, first, sameStart])).toEqual([{ ...first, text: "One  two" }]);
    expect(previewTTSQueue([first, next], 1)).toEqual([{ index: 0, text: "One two", cfi: first.cfi }]);
    expect(first.text).toBe(" One  two ");
  });

  it("returns empty context for zero and negative limits", () => {
    const context = { before: [first, next], after: [{ text: "Three", cfi: "" }] };
    for (const limit of [0, -1]) {
      expect(getTTSLyricContext([], context, context, context, limit)).toEqual({
        previous: [],
        future: [],
      });
    }
  });

  it("keeps nearest context on each side and excludes previous and current segments", () => {
    const [a, b, c, d, e, f] = "abcdef".split("").map((text) => ({ text, cfi: "" }));
    expect(getTTSLyricContext(
      [first],
      { before: [a, b], after: [] },
      { before: [b, c, sameStart], after: [c, first, d] },
      { before: [], after: [d, e, f] },
      2,
    )).toEqual({ previous: [b, c], future: [d, e] });
  });
});
