// @vitest-environment jsdom
import { ok } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const source = (path: string) => readFileSync(resolve(repositoryRoot, path), "utf8");

function touch(target: EventTarget, type: string, x: number, y: number) {
  const point = { screenX: x, screenY: y, clientX: x, clientY: y };
  const event = Object.assign(new Event(type, { cancelable: true }), {
    changedTouches: [point],
    touches: type === "touchstart" || type === "touchmove" ? [point] : [],
  });
  target.dispatchEvent(event);
  return event;
}

interface Section {
  height: number;
  writingMode?: string;
  load?: () => Promise<string>;
}

interface TestView {
  element: HTMLElement;
  document: Document;
  expand(): void;
}

type TestPaginator = HTMLElement & {
  containerPosition: number;
  primaryIndex: number;
  next(): Promise<void>;
  prev(): Promise<void>;
  goTo(target: { index: number }): Promise<void>;
  render(): void;
  destroy(): void;
  preserveScrollAnchor(doc: Document, mutate: () => void): void;
  fixture(): {
    container: HTMLElement;
    views: Map<number, TestView>;
    setPrimary(index: number): void;
    setFilling(filling: boolean): void;
    setBounds(position: number): void;
    getBounds(): [number, number, number];
    flushScrolledState(): void;
    getAnchor(): Range;
    animateTo(offset: number): Promise<void>;
    load(index: number): Promise<void>;
    fill(): Promise<void>;
  };
};

function paginatorFixture(sections: Section[], vertical = false) {
  // Execute the real classes and expose private entry points for the DOM fixture.
  const script = source("packages/foliate-js/paginator.js")
    .replace(/^import .*$/m, "")
    .replace(/^export /gm, "")
    .replace(/^if \(!customElements.get.*$/m, "")
    .replace(
      "    get #primaryView() {",
      `    fixture() {
        this.#vertical = ${vertical};
        this.#lastLayout = { flow: 'scrolled', width: 100, height: 100,
          marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
          gap: 0, columnWidth: 100, columnCount: 1 };
        return {
          container: this.#container,
          views: this.#views,
          setPrimary: index => { this.#primaryIndex = index; },
          setFilling: filling => { this.#filling = filling; },
          setBounds: position => { this.#scrollBounds = [position, 100, 100]; },
          getBounds: () => this.#scrollBounds,
          flushScrolledState: () => this.#flushScrolledState(),
          getAnchor: () => this.#anchor,
          animateTo: offset => this.#scrollTo(offset, 'page', true),
          load: index => this.#loadAdjacentSection(index),
          fill: () => this.#fillPromise,
        };
      }
      get #primaryView() {`,
    );
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  const createPaginator = new Function(
    "ResizeObserver",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "defaultCFIFilter",
    `const customElements = { define: (_, Paginator) => Paginator };
     ${script}
     return Paginator;`,
  );
  const Paginator = createPaginator(
    class {
      observe() {}
      unobserve() {}
    },
    () => new EventTarget(),
    (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    },
    (id: number) => frames.delete(id),
    (node: Node) =>
      node.nodeType === Node.ELEMENT_NODE ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  ) as CustomElementConstructor;
  const name = `test-scroll-paginator-${++paginatorId}`;
  customElements.define(name, Paginator);
  const paginator = new Paginator() as TestPaginator;
  paginator.setAttribute("flow", "scrolled");
  paginator.setAttribute("no-background", "");
  const fixture = paginator.fixture();
  const axis = vertical ? "width" : "height";
  const scrollProp = vertical ? "scrollLeft" : "scrollTop";
  const sign = vertical ? -1 : 1;
  const { container } = fixture;
  const elementSize = (element: Element) =>
    Number.parseFloat((element as HTMLElement).style[axis]) || 0;
  const extent = () =>
    Array.from(container.children).reduce((sum, child) => sum + elementSize(child), 0);
  let position = 0;
  const clamp = (value: number) => sign * Math.max(0, Math.min(extent() - 100, sign * value));
  Object.defineProperties(container, {
    clientWidth: { value: 100 },
    clientHeight: { value: 100 },
    scrollWidth: { get: vertical ? extent : () => 100 },
    scrollHeight: { get: vertical ? () => 100 : extent },
    [scrollProp]: {
      get: () => {
        position = clamp(position);
        return position;
      },
      set: (value: number) => {
        position = clamp(value);
      },
    },
  });
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal("visualViewport", { scale: 1 });
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag, options) => {
    const element = createElement(tag, options);
    if (tag === "div") {
      element.getBoundingClientRect = () =>
        vertical
          ? new DOMRect(0, 0, elementSize(element), 100)
          : new DOMRect(0, 0, 100, elementSize(element));
    }
    if (tag === "iframe") {
      Object.defineProperty(element, "srcdoc", {
        set: (value: string) => {
          const section = sections[Number(value)];
          const doc = document.implementation.createHTMLDocument();
          doc.body.style.writingMode =
            section.writingMode ?? (vertical ? "vertical-rl" : "horizontal-tb");
          doc.documentElement.getBoundingClientRect = () =>
            vertical
              ? new DOMRect(0, 0, section.height, 100)
              : new DOMRect(0, 0, 100, section.height);
          Object.defineProperties(doc, {
            defaultView: { value: window },
            fonts: { value: { ready: new Promise(() => {}) } },
          });
          Object.defineProperty(element, "contentDocument", { value: doc });
          queueMicrotask(() => element.dispatchEvent(new Event("load")));
        },
      });
    }
    return element;
  });
  Object.assign(paginator, {
    sections: sections.map((section, index) => ({
      load: section.load ?? (async () => `section-${index}`),
      loadContent: async () => String(index),
    })),
  });
  fixture.setPrimary(0);
  return {
    ...fixture,
    paginator,
    frames,
    getView(index: number) {
      const view = fixture.views.get(index);
      ok(view, `Expected section ${index} to be loaded`);
      return view;
    },
    runFrame(now = performance.now() + 16) {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(now);
    },
  };
}

let paginatorId = 0;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("paginator scroll stability", () => {
  it.each([false, true])(
    "uses passive listeners and crosses mixed writing modes (vertical=%s)",
    async (vertical) => {
      const otherMode = vertical ? "horizontal-tb" : "vertical-rl";
      const t = paginatorFixture(
        [
          { height: 300, writingMode: otherMode },
          { height: 600 },
          { height: 300, writingMode: otherMode },
        ],
        vertical,
      );
      t.setPrimary(1);
      const addListener = vi.spyOn(EventTarget.prototype, "addEventListener");
      await t.load(1);
      await t.load(0);
      await t.load(2);
      expect([...t.views.keys()]).toEqual([1]);
      const doc = t.getView(1).document;
      const next = vi.spyOn(t.paginator, "next").mockResolvedValue();
      const prev = vi.spyOn(t.paginator, "prev").mockResolvedValue();
      const sign = vertical ? -1 : 1;
      const drag = (start: number, end: number, cross = 0) => {
        touch(doc, "touchstart", 80, 80);
        t.paginator.containerPosition = sign * end;
        const forward = start !== 0;
        touch(
          doc,
          "touchend",
          vertical ? 80 + (forward ? 60 : -60) : 80 + cross,
          vertical ? 80 + cross : 80 + (forward ? -60 : 60),
        );
      };
      t.paginator.containerPosition = sign * 500;
      drag(500, 500, 55);
      expect(next).not.toHaveBeenCalled();
      t.paginator.containerPosition = sign * 420;
      drag(420, 500);
      expect(next).not.toHaveBeenCalled();
      drag(500, 500);
      expect(next).toHaveBeenCalledOnce();
      t.paginator.containerPosition = 0;
      drag(0, 0);
      expect(prev).toHaveBeenCalledOnce();
      expect(
        addListener.mock.calls.filter(
          ([name, , options]) =>
            name.startsWith("touch") && typeof options === "object" && options.passive === false,
        ),
      ).toEqual([]);
      t.paginator.destroy();
    },
  );

  it("ignores an unloaded same-direction edge while filling and restores native listeners after pagination", async () => {
    const t = paginatorFixture([{ height: 600 }, { height: 600 }]);
    await t.load(0);
    const view = t.getView(0);
    const next = vi.spyOn(t.paginator, "next").mockResolvedValue();
    const drag = () => {
      touch(view.document, "touchstart", 30, 80);
      touch(view.document, "touchend", 30, 10);
    };
    t.paginator.containerPosition = 500;
    t.setFilling(true);
    drag();
    expect(next).not.toHaveBeenCalled();
    t.setFilling(false);
    drag();
    expect(next).toHaveBeenCalledOnce();

    const render = vi.spyOn(t.paginator, "render").mockImplementation(() => {});
    t.paginator.setAttribute("flow", "scrolled");
    expect(render).not.toHaveBeenCalled();
    t.paginator.setAttribute("gap", "7%");
    t.paginator.setAttribute("gap", "7%");
    expect(render).toHaveBeenCalledOnce();
    t.paginator.removeAttribute("flow");
    touch(view.document, "touchstart", 70, 40);
    expect(view.element.style.willChange).toBe("transform");
    touch(view.document, "touchend", 70, 40);
    expect(view.element.style.willChange).toBe("");
    touch(view.document, "touchstart", 70, 40);
    touch(view.document, "touchcancel", 70, 40);
    expect(view.element.style.willChange).toBe("");
    t.paginator.setAttribute("flow", "scrolled");
    touch(view.document, "touchstart", 70, 40);
    expect(touch(view.document, "touchmove", 30, 40).defaultPrevented).toBe(false);
    t.paginator.destroy();
  });

  it.each([false, true])(
    "keeps discrete inertia beyond the old page bounds (vertical=%s)",
    async (vertical) => {
      const t = paginatorFixture([{ height: 1_000 }], vertical);
      await t.load(0);
      t.paginator.setAttribute("no-continuous-scroll", "");
      t.paginator.setAttribute("scroll-inertia", "");
      t.setBounds(0);
      const sign = vertical ? -1 : 1;
      t.paginator.containerPosition = sign * 420;
      const doc = t.getView(0).document;
      touch(doc, "touchstart", 100, 100);
      const movement = touch(doc, "touchmove", vertical ? 0 : 100, vertical ? 100 : 0);
      expect(movement.defaultPrevented).toBe(true);
      touch(doc, "touchend", 0, 0);
      expect(Math.abs(t.paginator.containerPosition)).toBe(520);
      t.runFrame();
      expect(Math.abs(t.paginator.containerPosition)).toBeGreaterThan(520);
      expect(Math.abs(t.paginator.containerPosition)).toBeLessThanOrEqual(900);
      t.paginator.destroy();
    },
  );

  it.each([
    { vertical: false, release: "touchend" },
    { vertical: true, release: "touchcancel" },
  ])(
    "anchors prepends, expands, and idle trimming after $release (vertical=$vertical)",
    async ({ vertical, release }) => {
      const { promise: slow, resolve: resolveSection } = Promise.withResolvers<string>();
      const first = { height: 400, load: () => slow };
      const t = paginatorFixture([first, { height: 1_200 }], vertical);
      const sign = vertical ? -1 : 1;
      t.setPrimary(1);
      await t.load(1);
      t.paginator.containerPosition = sign * 20;
      const prepend = t.load(0);
      t.paginator.containerPosition = sign * 1_100;
      resolveSection("first");
      await prepend;
      expect(t.paginator.containerPosition).toBe(sign * 1_500);

      first.height = 480;
      t.getView(0).expand();
      expect(t.paginator.containerPosition).toBe(sign * 1_580);
      first.height = 300;
      t.getView(0).expand();
      expect(t.paginator.containerPosition).toBe(sign * 1_400);

      vi.useFakeTimers();
      t.paginator.setAttribute("no-preload", "");
      const doc = t.getView(1).document;
      touch(doc, "touchstart", 50, 50);
      t.container.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(275);
      expect(t.views.has(0)).toBe(true);
      touch(doc, release, 50, 50);
      vi.advanceTimersByTime(249);
      expect(t.views.has(0)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(t.views.has(0)).toBe(false);
      expect(t.paginator.containerPosition).toBe(sign * 1_100);
      t.paginator.destroy();
    },
  );

  it("adopts the visible text section when a previous chapter margin remains at the leading edge", async () => {
    const t = paginatorFixture([{ height: 300 }, { height: 1_200 }]);
    await t.load(0);
    await t.load(1);
    const { document: doc, element } = t.getView(1);
    doc.body.innerHTML = "<p>First paragraph</p><p>Second paragraph</p>";
    const [first, second] = Array.from(doc.querySelectorAll("p"));
    first.getBoundingClientRect = () => new DOMRect(0, 10, 100, 12);
    second.getBoundingClientRect = () => new DOMRect(0, 40, 100, 12);
    const syncA11y = vi.spyOn(element, "removeAttribute");
    t.paginator.containerPosition = 260;
    expect(t.paginator.primaryIndex).toBe(0);

    t.flushScrolledState();

    expect(t.paginator.primaryIndex).toBe(1);
    expect(t.getAnchor().startContainer).toBe(first);
    expect(syncA11y).toHaveBeenCalledWith("aria-hidden");
    t.paginator.destroy();
  });

  it.each([
    { vertical: false, useRaf: false },
    { vertical: false, useRaf: true },
    { vertical: true, useRaf: false },
    { vertical: true, useRaf: true },
  ])(
    "preserves expansion compensation during smooth scrolling (vertical=$vertical, rAF=$useRaf)",
    async ({ vertical, useRaf }) => {
      vi.useFakeTimers();
      const first = { height: 300 };
      const t = paginatorFixture([first, { height: useRaf ? 22_000 : 1_200 }], vertical);
      await t.load(0);
      await t.load(1);
      t.runFrame();
      const sign = vertical ? -1 : 1;
      const element = t.getView(0).element;
      t.paginator.setAttribute("animated", "");
      t.paginator.containerPosition = sign * 500;
      const animation = t.animateTo(800);
      if (useRaf) {
        t.runFrame(0);
        t.runFrame(150);
        expect(Math.abs(t.paginator.containerPosition)).toBe(725);
      } else {
        expect(element.style.transition).toContain("transform 300ms");
      }

      first.height = 380;
      t.getView(0).expand();
      expect(Math.abs(t.paginator.containerPosition)).toBe(useRaf ? 805 : 580);

      if (useRaf) {
        t.runFrame(225);
        expect(Math.abs(t.paginator.containerPosition)).toBe(861.25);
        t.runFrame(300);
      } else {
        element.dispatchEvent(
          Object.assign(new Event("transitionend"), { propertyName: "transform" }),
        );
      }
      expect(t.paginator.containerPosition).toBe(sign * 880);
      await animation;
      expect(t.paginator.containerPosition).toBe(sign * 880);
      expect(t.getBounds()[0]).toBe(sign * 880);
      vi.clearAllTimers();
      t.paginator.destroy();
    },
  );

  it("allows pinch zoom while constraining pans to the scroll axis", () => {
    const t = paginatorFixture([]);
    const root = t.container.getRootNode();
    ok(root instanceof ShadowRoot);
    const css = root.querySelector("style")?.textContent;
    expect(css).toMatch(
      /:host\(\[flow="scrolled"\]\) #container \{[^}]*touch-action: pan-y pinch-zoom;/,
    );
    expect(css).toMatch(
      /:host\(\[flow="scrolled"\]\) #container\.vertical \{[^}]*touch-action: pan-x pinch-zoom;/,
    );
    t.paginator.destroy();
  });

  it("reuses views without relocating after an asynchronous forward fill", async () => {
    const { promise: slow, resolve: resolveSection } = Promise.withResolvers<string>();
    const t = paginatorFixture([
      { height: 400 },
      { height: 300 },
      { height: 1_200, load: () => slow },
    ]);
    await t.load(0);
    await t.load(1);
    await t.paginator.goTo({ index: 1 });
    t.paginator.containerPosition = 510;
    resolveSection("third");
    await t.fill();
    expect(t.paginator.containerPosition).toBe(510);
    t.paginator.destroy();
  });

  it("coalesces scroll preload checks into one frame and uses the container extent", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => "second");
    const t = paginatorFixture([{ height: 1_200 }, { height: 600, load }]);
    await t.load(0);
    t.runFrame();
    const measureChapter = vi.spyOn(t.getView(0).element, "getBoundingClientRect");
    t.paginator.containerPosition = 720;
    for (let n = 0; n < 3; n++) t.container.dispatchEvent(new Event("scroll"));
    expect(t.frames.size).toBe(1);
    expect(load).not.toHaveBeenCalled();
    t.runFrame();
    expect(measureChapter).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledOnce();
    await t.fill();
    expect([...t.views.keys()]).toEqual([0, 1]);
    vi.clearAllTimers();
    t.paginator.destroy();
  });

  it("coalesces same-size redraws and cancels the pending overlayer frame on destruction", async () => {
    const section = { height: 500 };
    const t = paginatorFixture([section]);
    const redraw = vi.fn();
    t.paginator.addEventListener("create-overlayer", (event) => {
      (event as CustomEvent).detail.attach({ element: document.createElement("div"), redraw });
    });
    await t.load(0);
    t.runFrame();
    const view = t.getView(0);
    section.height = 500.2;
    view.expand();
    view.expand();
    expect(view.element.style.height).toBe("500px");
    expect(t.frames.size).toBe(1);
    t.runFrame();
    expect(redraw).toHaveBeenCalledOnce();
    view.expand();
    t.paginator.destroy();
    t.runFrame();
    expect(redraw).toHaveBeenCalledOnce();
  });

  it("preserves a visible paragraph when its translation takes over as the anchor", async () => {
    const section = { height: 1_000 };
    const t = paginatorFixture([section]);
    await t.load(0);
    const { document: doc } = t.getView(0);
    doc.body.innerHTML = '<p data-translate-id="para_0">Original paragraph</p>';
    const original = doc.body.firstElementChild;
    ok(original);
    original.getBoundingClientRect = () =>
      original.hasAttribute("data-original-hidden") ? new DOMRect() : new DOMRect(0, 200, 100, 60);
    t.paginator.containerPosition = 220;
    t.paginator.preserveScrollAnchor(doc, () => {
      original.setAttribute("data-original-hidden", "true");
      const translation = doc.createElement("div");
      translation.className = "readany-translation";
      original.after(translation);
      translation.getBoundingClientRect = () => new DOMRect(0, 300, 100, 60);
      section.height = 1_100;
    });
    expect(t.paginator.containerPosition).toBe(320);
    t.paginator.destroy();
  });

  it("anchors on a visible paragraph inside nested blocks that start above the viewport", async () => {
    const t = paginatorFixture([{ height: 1_000 }]);
    await t.load(0);
    const { document: doc } = t.getView(0);
    doc.body.innerHTML =
      "<blockquote><ul><li><p>Previous paragraph</p><p>Visible paragraph</p></li></ul></blockquote>";
    const [quote, item, previous, visible] = Array.from(doc.querySelectorAll("blockquote, li, p"));
    quote.getBoundingClientRect = () => new DOMRect(0, 80, 100, 500);
    item.getBoundingClientRect = () => new DOMRect(0, 160, 100, 300);
    previous.getBoundingClientRect = () => new DOMRect(0, 180, 100, 20);
    visible.getBoundingClientRect = () => new DOMRect(0, 232, 100, 40);
    t.paginator.containerPosition = 220;

    t.paginator.preserveScrollAnchor(doc, () => {
      visible.getBoundingClientRect = () => new DOMRect(0, 282, 100, 40);
    });

    expect(t.paginator.containerPosition).toBe(270);
    t.paginator.destroy();
  });
});

function readerFixture(contents: { index: number; doc: Document; overlayer?: object }[] = []) {
  const html = source("packages/app-expo/assets/reader/reader.template.html");
  const script = html.slice(
    html.indexOf("<script>") + "<script>".length,
    html.indexOf("</script>"),
  );
  const messages: { type: string; paragraphs?: { text: string }[] }[] = [];
  const renderer = Object.assign(new EventTarget(), {
    primaryIndex: 1,
    containerPosition: 0,
    getContents: () => contents,
    preserveScrollAnchor: vi.fn((_doc: Document, mutate: () => void) => mutate()),
  });
  const reader = Object.assign(new EventTarget(), { renderer });
  let time = 1_000;
  const windowStub = {
    innerWidth: 100,
    top: { innerWidth: 100 },
    addEventListener: () => {},
    ReactNativeWebView: { postMessage: (message: string) => messages.push(JSON.parse(message)) },
    requestAnimationFrame: (callback: () => void) => queueMicrotask(callback),
  };
  const invalidateWordWise = vi.fn();
  const api = new Function(
    "window",
    "document",
    "performance",
    "Overlayer",
    `
    ${script}
    return { attachNoteLongPress, attachPullBookmarkListener, attachTapListener, handleCommand,
      setup(reader, invalidate) {
        view = reader;
        wordWiseReader = { invalidate, hitTest() {} };
        attachSectionAnnotationListener(reader);
        attachMomentumTapGuard(reader);
      },
      setMode(value) { currentViewMode = value; },
    };`,
  )(windowStub, document, { now: () => time }, { highlight: vi.fn(), squiggly: vi.fn() });
  api.setup(reader, invalidateWordWise);
  return {
    api,
    reader,
    renderer,
    messages,
    invalidateWordWise,
    commands: windowStub as typeof windowStub & {
      doGetChapterParagraphs(): void;
      doInjectChapterTranslations(
        results: { paragraphId: string; translatedText: string }[],
      ): Promise<void>;
      doApplyChapterTranslationVisibility(original: boolean, translation: boolean): void;
      doRemoveChapterTranslations(): void;
    },
    advanceTime: (amount: number) => {
      time += amount;
    },
  };
}

function chapter(body = "") {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = body;
  return doc;
}

describe("mobile reader scroll bridge", () => {
  it("keeps touchstart/move passive in scrolling and limits bookmark move interception to an active paginated pull", () => {
    const t = readerFixture();
    const doc = chapter();
    const add = vi.spyOn(doc, "addEventListener");
    const remove = vi.spyOn(doc, "removeEventListener");
    t.api.setMode("scroll");
    t.api.attachNoteLongPress(doc);
    t.api.attachPullBookmarkListener(doc);
    touch(doc, "touchstart", 40, 10);
    touch(doc, "touchcancel", 40, 10);
    expect(
      add.mock.calls.filter(
        ([type, , options]) =>
          ["touchstart", "touchmove"].includes(type) &&
          typeof options === "object" &&
          options.passive === false,
      ),
    ).toEqual([]);
    t.api.setMode("paginated");
    touch(doc, "touchstart", 40, 10);
    const move = add.mock.calls.find(
      ([type, , options]) =>
        type === "touchmove" && typeof options === "object" && options.passive === false,
    );
    expect(move?.[2]).toEqual({ passive: false, capture: true });
    touch(doc, "touchcancel", 40, 10);
    expect(remove).toHaveBeenCalledWith("touchmove", move?.[1], true);
  });

  it("suppresses tap actions during momentum or viewport movement and accepts a settled tap", () => {
    const t = readerFixture();
    const doc = chapter();
    Object.defineProperty(doc, "getSelection", { value: () => null });
    t.api.attachTapListener(doc);
    t.api.setMode("scroll");
    const tapCount = () => t.messages.filter((message) => message.type === "tap").length;
    t.renderer.dispatchEvent(new Event("scroll"));
    t.advanceTime(79);
    touch(doc, "touchstart", 50, 50);
    touch(doc, "touchend", 50, 50);
    expect(tapCount()).toBe(0);
    t.advanceTime(2);
    touch(doc, "touchstart", 50, 50);
    t.renderer.containerPosition = 3;
    touch(doc, "touchend", 50, 50);
    expect(tapCount()).toBe(0);
    touch(doc, "touchstart", 50, 50);
    touch(doc, "touchend", 50, 50);
    expect(tapCount()).toBe(1);
  });

  it("extracts, injects, toggles and removes translations in the primary document with anchor protection", async () => {
    const previous = chapter("<p>Previous chapter</p>");
    const primary = chapter("<p>Primary chapter</p>");
    const t = readerFixture([
      { index: 0, doc: previous },
      { index: 1, doc: primary },
    ]);
    t.commands.doGetChapterParagraphs();
    expect(t.messages.at(-1)?.paragraphs?.[0]?.text).toBe("Primary chapter");
    await t.commands.doInjectChapterTranslations([
      { paragraphId: "para_0", translatedText: "Translated" },
    ]);
    t.commands.doApplyChapterTranslationVisibility(false, true);
    const translation = primary.querySelector(".readany-translation");
    expect(translation?.getAttribute("data-solo")).toBe("true");
    expect(translation?.getAttribute("data-hidden")).toBe("false");
    expect(primary.querySelector("p")?.getAttribute("data-original-hidden")).toBe("true");
    expect(previous.body.innerHTML).toBe("<p>Previous chapter</p>");
    t.commands.doRemoveChapterTranslations();
    expect(primary.querySelector(".readany-translation")).toBeNull();
    expect(t.renderer.preserveScrollAnchor.mock.calls.map(([doc]) => doc)).toEqual([
      primary,
      primary,
      primary,
    ]);
    expect(t.invalidateWordWise.mock.calls).toEqual([[primary], [primary], [primary]]);
  });

  it("replays only a slow overlay's own annotations, and caches only completed draws", async () => {
    const slow = { index: 1, doc: chapter(), overlayer: undefined as object | undefined };
    const other = { index: 2, doc: chapter(), overlayer: undefined as object | undefined };
    const t = readerFixture([slow, other]);
    const draw = vi.fn();
    const addAnnotation = vi.fn(async (annotation: { value: string }) => {
      const content = annotation.value === "slow" ? slow : other;
      if (content.overlayer) {
        t.reader.dispatchEvent(
          new CustomEvent("draw-annotation", { detail: { annotation, draw, doc: content.doc } }),
        );
      }
      return { index: content.index };
    });
    const deleteAnnotation = vi.fn(async () => {});
    Object.assign(t.reader, { addAnnotation, deleteAnnotation });
    const first = { value: "slow", color: "yellow" };
    const unrelated = { value: "other" };
    await t.api.handleCommand({ type: "addAnnotation", annotation: first });
    await t.api.handleCommand({ type: "addAnnotation", annotation: unrelated });
    expect(draw).not.toHaveBeenCalled();
    const createOverlay = () =>
      t.reader.dispatchEvent(new CustomEvent("create-overlay", { detail: { index: 1 } }));
    createOverlay();
    await Promise.resolve();
    expect(addAnnotation).toHaveBeenCalledTimes(2);
    createOverlay();
    slow.overlayer = {};
    await Promise.resolve();
    expect(addAnnotation.mock.calls.map(([annotation]) => annotation.value)).toEqual([
      "slow",
      "other",
      "slow",
    ]);
    expect(draw).toHaveBeenCalledOnce();
    createOverlay();
    await Promise.resolve();
    expect(draw).toHaveBeenCalledOnce();
    const edited = { ...first, color: "blue" };
    await t.api.handleCommand({ type: "addAnnotation", annotation: edited });
    expect(draw).toHaveBeenCalledTimes(2);
    slow.doc = chapter();
    createOverlay();
    await Promise.resolve();
    expect(addAnnotation.mock.calls.at(-1)?.[0]).toBe(edited);
    expect(draw).toHaveBeenCalledTimes(3);
    await t.api.handleCommand({ type: "removeAnnotation", annotation: edited });
    expect(deleteAnnotation).toHaveBeenCalledWith(edited);
    slow.doc = chapter();
    createOverlay();
    await Promise.resolve();
    expect(draw).toHaveBeenCalledTimes(3);
  });
});
