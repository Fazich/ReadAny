// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type NativeTheme = "light" | "dark";

const native = vi.hoisted(() => ({
  setTheme: vi.fn<(theme: NativeTheme | null) => Promise<void>>(),
  isTauri: vi.fn<() => boolean>(),
  theme: vi.fn<() => Promise<NativeTheme | null>>(),
  onThemeChanged:
    vi.fn<(handler: (event: { payload: NativeTheme }) => void) => Promise<() => void>>(),
}));

vi.mock("@tauri-apps/api/app", () => ({ setTheme: native.setTheme }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: native.isTauri }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ theme: native.theme, onThemeChanged: native.onThemeChanged }),
}));

let mediaQuery: EventTarget & { matches: boolean };

function emitNativeTheme(payload: NativeTheme) {
  const [handler] = native.onThemeChanged.mock.calls[0] ?? [];
  assert(handler, "Expected the native theme listener to be registered");
  handler({ payload });
}

function holdNativeClear() {
  let release = () => {};
  let notifyStarted = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  native.setTheme.mockImplementation(async (theme) => {
    if (theme !== null) return;
    notifyStarted();
    await pending;
  });
  return { started, release };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  mediaQuery = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => mediaQuery),
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.isTauri.mockReturnValue(false);
  native.setTheme.mockResolvedValue(undefined);
  native.theme.mockResolvedValue(null);
  native.onThemeChanged.mockResolvedValue(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("desktop theme", () => {
  it("resolves system preferences and restores a stored manual theme", async () => {
    localStorage.setItem("readany-theme", "oled");
    const theme = await import("../../../app/src/lib/theme");
    expect(theme.resolveTheme("system", true)).toBe("dark");
    expect(theme.resolveTheme("system", false)).toBe("light");
    expect(theme.resolveTheme("sepia", true)).toBe("sepia");
    expect(theme.getThemePreference()).toBe("oled");
    expect(theme.getResolvedTheme()).toBe("oled");
    theme.initDesktopTheme();
    expect(document.documentElement.dataset.theme).toBe("oled");
  });

  it("falls back to System and initializes when matchMedia is unavailable", async () => {
    localStorage.setItem("readany-theme", "invalid");
    vi.stubGlobal("matchMedia", undefined);
    const theme = await import("../../../app/src/lib/theme");
    expect(theme.getThemePreference()).toBe("system");
    expect(theme.getResolvedTheme()).toBe("light");
    expect(() => theme.initDesktopTheme()).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("notifies mounted useAppTheme subscribers and updates the document and storage", async () => {
    const theme = await import("../../../app/src/lib/theme");
    const element = document.createElement("div");
    const root = createRoot(element);
    function Consumer() {
      const { preference, resolvedTheme, isDark } = theme.useAppTheme();
      return `${preference}/${resolvedTheme}/${isDark}`;
    }

    try {
      act(() => root.render(createElement(Consumer)));
      expect(element.textContent).toBe("system/light/false");
      await act(async () => theme.applyThemePreference("oled"));
      expect(element.textContent).toBe("oled/oled/true");
      expect(document.documentElement.dataset.theme).toBe("oled");
      expect(localStorage.getItem("readany-theme")).toBe("oled");
    } finally {
      act(() => root.unmount());
    }
  });

  it("clears the native override before reading System and ignores events during the clear", async () => {
    native.isTauri.mockReturnValue(true);
    native.theme.mockResolvedValue("light");
    localStorage.setItem("readany-theme", "dark");
    const theme = await import("../../../app/src/lib/theme");
    theme.initDesktopTheme();
    await theme.applyThemePreference("dark");

    const clear = holdNativeClear();
    const system = theme.applyThemePreference("system");
    await clear.started;
    expect(native.setTheme.mock.calls).toEqual([["dark"], [null]]);
    expect(native.theme).not.toHaveBeenCalled();

    emitNativeTheme("light");
    mediaQuery.dispatchEvent(new Event("change"));
    expect(theme.getResolvedTheme()).toBe("dark");
    expect(native.theme).not.toHaveBeenCalled();

    clear.release();
    await system;
    expect(native.theme).toHaveBeenCalledTimes(1);
    expect(native.setTheme.mock.invocationCallOrder[1]).toBeLessThan(
      native.theme.mock.invocationCallOrder[0],
    );
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("keeps Sepia when a pending System read and native events arrive after the manual selection", async () => {
    native.isTauri.mockReturnValue(true);
    native.theme.mockResolvedValue("dark");
    localStorage.setItem("readany-theme", "dark");
    const theme = await import("../../../app/src/lib/theme");
    theme.initDesktopTheme();
    await theme.applyThemePreference("dark");

    const clear = holdNativeClear();
    const system = theme.applyThemePreference("system");
    await clear.started;
    const sepia = theme.applyThemePreference("sepia");
    emitNativeTheme("light");
    expect(document.documentElement.dataset.theme).toBe("sepia");
    expect(native.setTheme.mock.calls).toEqual([["dark"], [null]]);
    expect(native.theme).not.toHaveBeenCalled();

    clear.release();
    await Promise.all([system, sepia]);
    expect(native.setTheme.mock.calls).toEqual([["dark"], [null], ["light"]]);
    expect(native.theme.mock.invocationCallOrder[0]).toBeLessThan(
      native.setTheme.mock.invocationCallOrder[2],
    );
    expect(theme.getResolvedTheme()).toBe("sepia");
    expect(localStorage.getItem("readany-theme")).toBe("sepia");
  });

  it("uses native and matchMedia fallback changes in System and ignores them in manual mode", async () => {
    native.isTauri.mockReturnValue(true);
    const theme = await import("../../../app/src/lib/theme");
    theme.initDesktopTheme();
    await theme.applyThemePreference("system");
    expect(theme.getResolvedTheme()).toBe("light");

    emitNativeTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    await act(async () => mediaQuery.dispatchEvent(new Event("change")));
    expect(document.documentElement.dataset.theme).toBe("light");

    mediaQuery.matches = true;
    await act(async () => mediaQuery.dispatchEvent(new Event("change")));
    expect(document.documentElement.dataset.theme).toBe("dark");

    await theme.applyThemePreference("sepia");
    native.theme.mockClear();
    emitNativeTheme("light");
    mediaQuery.matches = false;
    await act(async () => mediaQuery.dispatchEvent(new Event("change")));
    expect(native.theme).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.theme).toBe("sepia");
  });
});
