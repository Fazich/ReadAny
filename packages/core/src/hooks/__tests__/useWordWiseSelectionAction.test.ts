// @vitest-environment jsdom
import { StrictMode, act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWordWiseStore } from "../../stores/wordwise-store";
import { type WordWiseDictionary, lookupSelectionWord } from "../../wordwise/dictionary";
import { useWordWiseSelectionAction } from "../useWordWiseSelectionAction";

vi.mock("../../stores/persist", () => ({
  withPersist: (_key: string, creator: unknown) => creator,
}));

const dictionary: WordWiseDictionary = {
  v: 1,
  w: {
    detective: ["侦探", 4, "dɪˈtektɪv", "n. 侦探"],
    pursue: ["追求", 3, "pəˈsjuː", "vt. 追赶，追求"],
  },
  i: { pursued: "pursue" },
};

type Options = Parameters<typeof useWordWiseSelectionAction>[0];

function deferredDictionary() {
  let resolve!: (value: WordWiseDictionary) => void;
  const request = new Promise<WordWiseDictionary>((done) => {
    resolve = done;
  });
  return { loadDictionary: () => request, resolve };
}

describe("useWordWiseSelectionAction", () => {
  let root: Root;
  let action: ReturnType<typeof useWordWiseSelectionAction>;
  const loadDictionary = vi.fn(async () => dictionary);

  function Host(props: Options) {
    action = useWordWiseSelectionAction(props);
    return null;
  }

  async function render(text: string, overrides: Partial<Options> = {}) {
    const options = {
      text,
      dictResult: null,
      remoteTranslation: null,
      loadDictionary,
      ...overrides,
    };
    await act(async () =>
      root.render(createElement(StrictMode, null, createElement(Host, options))),
    );
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    useWordWiseStore.setState({
      bookWordWiseEnabled: {},
      customWords: {},
      hintLevel: 5,
      knownWords: [],
    });
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it.each([false, true])(
    "toggles a level-4 word at hintLevel 5 with book Word Wise enabled=%s",
    async (enabled) => {
      useWordWiseStore.getState().setBookWordWise("book", enabled);
      useWordWiseStore.getState().markWordKnown("detective");
      await render("detective", {
        dictResult: lookupSelectionWord(dictionary, "detective", "zh-CN"),
      });
      expect(action).toMatchObject({ status: "add", lemma: "detective" });
      await act(action.toggle);
      expect(action.status).toBe("added");
      expect(useWordWiseStore.getState()).toMatchObject({
        knownWords: [],
        customWords: { detective: { gloss: "侦探", phonetic: "dɪˈtektɪv", detail: "n. 侦探" } },
      });
      await act(action.toggle);
      expect(action.status).toBe("add");
    },
  );

  it("shares a canonical saved lemma between traditional Chinese remote and simplified Chinese offline results", async () => {
    await render("pursued", {
      dictResult: lookupSelectionWord(dictionary, "pursued", "zh-TW"),
      remoteTranslation: "追趕。",
    });
    expect(action).toMatchObject({ status: "add", lemma: "pursue" });
    await act(action.toggle);
    expect(useWordWiseStore.getState().customWords).toEqual({
      pursue: expect.objectContaining({ gloss: "追趕", detail: "追趕。" }),
    });
    await render("pursue", { dictResult: lookupSelectionWord(dictionary, "pursue", "zh-CN") });
    expect(action.status).toBe("added");
    await act(action.toggle);
    expect(useWordWiseStore.getState().customWords).toEqual({});
  });

  it("saves accented dictionary misses and shares status between NFC and NFD", async () => {
    const detail = "咖啡馆；这个词也指供应饮品和点心的小餐馆。\n译文第二行";
    await render("“cafe\u0301,”", { remoteTranslation: detail });
    expect(action).toMatchObject({ status: "add", lemma: "café" });
    await act(action.toggle);
    expect(useWordWiseStore.getState().customWords.café).toMatchObject({ gloss: "咖啡馆", detail });
    await render("café", { remoteTranslation: "咖啡馆" });
    expect(action.status).toBe("added");
  });

  it.each([
    ["two words", "两个单词"],
    ["detective", null],
    ["café noir", "黑咖啡"],
  ])(
    "hides the action for unsupported or untranslated input %j",
    async (text, remoteTranslation) => {
      await render(text, { remoteTranslation });
      expect(action.status).toBe("hidden");
      await act(action.toggle);
      expect(useWordWiseStore.getState().customWords).toEqual({});
    },
  );

  it("waits for the canonical lemma before toggling with a pending dictionary", async () => {
    const { loadDictionary, resolve } = deferredDictionary();
    await render("pursued", { remoteTranslation: "追趕", loadDictionary });
    await act(async () => {
      const toggled = action.toggle();
      expect(useWordWiseStore.getState().customWords).toEqual({});
      resolve(dictionary);
      await toggled;
    });
    expect(action).toMatchObject({ status: "added", lemma: "pursue" });
    expect(Object.keys(useWordWiseStore.getState().customWords)).toEqual(["pursue"]);
  });

  it("ignores an in-flight action from a previous selection and falls back on dictionary failure", async () => {
    const { loadDictionary, resolve } = deferredDictionary();
    await render("pursued", { remoteTranslation: "追趕", loadDictionary });
    const toggled = action.toggle();
    await render("cafe\u0301", {
      remoteTranslation: "咖啡馆",
      loadDictionary: vi.fn().mockRejectedValue(new Error("offline")),
    });
    await act(async () => {
      resolve(dictionary);
      await toggled;
    });
    expect(useWordWiseStore.getState().customWords).toEqual({});
    expect(action).toMatchObject({ status: "add", lemma: "café" });
    await act(action.toggle);
    expect(action.status).toBe("added");
  });

  it("honors Add when the pending lookup resolves to an already saved lemma", async () => {
    useWordWiseStore.getState().addCustomWord({ lemma: "pursue", gloss: "追求" });
    const { loadDictionary, resolve } = deferredDictionary();
    await render("pursued", { remoteTranslation: "追趕", loadDictionary });
    expect(action).toMatchObject({ status: "add", lemma: "pursued" });

    await act(async () => {
      const toggled = action.toggle();
      resolve(dictionary);
      await toggled;
    });

    expect(action).toMatchObject({ status: "added", lemma: "pursue" });
    expect(Object.keys(useWordWiseStore.getState().customWords)).toEqual(["pursue"]);
  });

  it("cancels a pending toggle when the translation changes", async () => {
    const { loadDictionary, resolve } = deferredDictionary();
    await render("pursued", { remoteTranslation: "追趕", loadDictionary });
    const toggled = action.toggle();
    await render("pursued", { remoteTranslation: "追求", loadDictionary });
    await act(async () => {
      resolve(dictionary);
      await toggled;
    });

    expect(useWordWiseStore.getState().customWords).toEqual({});
    expect(action).toMatchObject({ status: "add", lemma: "pursue" });
  });

  it("cancels a pending toggle on unmount", async () => {
    const { loadDictionary, resolve } = deferredDictionary();
    await render("pursued", { remoteTranslation: "追趕", loadDictionary });
    const toggled = action.toggle();
    act(() => root.unmount());
    resolve(dictionary);
    await toggled;

    expect(useWordWiseStore.getState().customWords).toEqual({});
  });

  it("adds once when Add is clicked twice during a pending lookup", async () => {
    const { loadDictionary, resolve } = deferredDictionary();
    await render("pursued", { remoteTranslation: "追趕", loadDictionary });
    const onStoreChange = vi.fn();
    const unsubscribe = useWordWiseStore.subscribe(onStoreChange);
    try {
      await act(async () => {
        const first = action.toggle();
        const second = action.toggle();
        resolve(dictionary);
        await Promise.all([first, second]);
      });
    } finally {
      unsubscribe();
    }

    expect(onStoreChange).toHaveBeenCalledTimes(1);
    expect(action).toMatchObject({ status: "added", lemma: "pursue" });
    expect(Object.keys(useWordWiseStore.getState().customWords)).toEqual(["pursue"]);
  });
});
