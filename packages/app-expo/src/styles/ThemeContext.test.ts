// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_MAP, ThemeProvider, useTheme } from "./ThemeContext";

const native = vi.hoisted(() => ({
  useColorScheme: vi.fn<() => "light" | "dark" | null>(),
  setColorScheme: vi.fn(),
  getItem: vi.fn<() => string | null>(),
  getItemAsync: vi.fn<() => Promise<string | null>>(),
  setItemAsync: vi.fn<(key: string, value: string) => Promise<void>>(),
}));

vi.mock("react-native", () => ({
  Appearance: { setColorScheme: native.setColorScheme },
  useColorScheme: native.useColorScheme,
}));
vi.mock("expo-secure-store", () => ({
  getItem: native.getItem,
  getItemAsync: native.getItemAsync,
  setItemAsync: native.setItemAsync,
}));

describe("ThemeProvider", () => {
  let root: Root;
  let theme: ReturnType<typeof useTheme>;

  function Consumer() {
    theme = useTheme();
    return null;
  }

  function render() {
    act(() => root.render(createElement(ThemeProvider, null, createElement(Consumer))));
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.resetAllMocks();
    native.useColorScheme.mockReturnValue("light");
    native.getItem.mockReturnValue(null);
    native.getItemAsync.mockResolvedValue(null);
    native.setItemAsync.mockResolvedValue(undefined);
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("follows system changes and keeps native appearance automatic", () => {
    render();
    expect(theme).toMatchObject({ preference: "system", mode: "light", isDark: false });
    expect(native.setColorScheme).toHaveBeenLastCalledWith(null);

    native.useColorScheme.mockReturnValue("dark");
    render();
    expect(theme).toMatchObject({ preference: "system", mode: "dark", isDark: true });
    expect(native.setColorScheme).toHaveBeenLastCalledWith(null);

    native.useColorScheme.mockReturnValue(null);
    render();
    expect(theme.mode).toBe("light");
    expect(native.getItemAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["light", "light"],
    ["dark", "dark"],
    ["oled", "dark"],
    ["sepia", "light"],
    ["system", null],
  ] as const)("restores a saved %s preference on the first render", (saved, appearance) => {
    native.getItem.mockReturnValue(saved);
    render();
    expect(native.getItem).toHaveBeenCalledWith("readany-theme");
    expect(theme.preference).toBe(saved);
    expect(theme.mode).toBe(saved === "system" ? "light" : saved);
    expect(native.setColorScheme).toHaveBeenLastCalledWith(appearance);
    expect(native.getItemAsync).not.toHaveBeenCalled();
  });

  it("falls back to system for an invalid saved value", () => {
    native.getItem.mockReturnValue("invalid");
    render();
    expect(theme.preference).toBe("system");
  });

  it("falls back to async storage if the synchronous read throws", async () => {
    native.getItem.mockImplementation(() => {
      throw new Error("Secure Store unavailable synchronously");
    });
    native.getItemAsync.mockResolvedValue("sepia");
    await act(async () => {
      root.render(createElement(ThemeProvider, null, createElement(Consumer)));
    });
    expect(theme.preference).toBe("sepia");
    expect(native.getItemAsync).toHaveBeenCalledWith("readany-theme");
  });

  it("persists manual selections and clears the native override when switching back", async () => {
    render();
    await act(async () => theme.setMode("oled"));
    expect(theme).toMatchObject({ preference: "oled", mode: "oled", isDark: true });
    expect(native.setItemAsync).toHaveBeenLastCalledWith("readany-theme", "oled");
    expect(native.setColorScheme).toHaveBeenLastCalledWith("dark");

    await act(async () => theme.setMode("system"));
    expect(theme.mode).toBe("light");
    expect(native.setItemAsync).toHaveBeenLastCalledWith("readany-theme", "system");
    expect(native.setColorScheme).toHaveBeenLastCalledWith(null);
  });

  it("queues a newer write while the previous SecureStore write is pending", async () => {
    let finishFirstWrite = () => {};
    const firstWrite = new Promise<void>((resolve) => {
      finishFirstWrite = resolve;
    });
    const persisted: string[] = [];
    native.setItemAsync.mockImplementation(async (_key, value) => {
      if (value === "dark") await firstWrite;
      persisted.push(value);
    });
    render();

    await act(async () => theme.setMode("dark"));
    await act(async () => theme.setMode("sepia"));
    expect(theme.mode).toBe("sepia");
    expect(native.setItemAsync.mock.calls).toEqual([["readany-theme", "dark"]]);
    expect(persisted).toEqual([]);

    await act(async () => finishFirstWrite());
    expect(native.setItemAsync.mock.calls).toEqual([
      ["readany-theme", "dark"],
      ["readany-theme", "sepia"],
    ]);
    expect(persisted).toEqual(["dark", "sepia"]);
  });
});

function relativeLuminance(hex: string) {
  const rgb = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const desktopCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../../app/src/styles/globals.css"),
  "utf8",
);

describe.each(["dark", "oled"] as const)("%s palette text contrast", (mode) => {
  it("meets WCAG AA on mobile surfaces", () => {
    const colors = THEME_MAP[mode];
    const pairs = [
      ["foreground", "background"],
      ["cardForeground", "card"],
      ["primaryForeground", "primary"],
      ["accentForeground", "accent"],
      ["mutedForeground", "background"],
      ["mutedForeground", "card"],
      ["mutedForeground", "muted"],
      ["mutedForeground", "accent"],
    ] as const;
    for (const [foreground, background] of pairs) {
      expect(
        contrast(colors[foreground], colors[background]),
        `${foreground}/${background}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("meets WCAG AA on desktop surfaces", () => {
    const block = desktopCss.match(new RegExp(`\\[data-theme="${mode}"\\]\\s*\\{([^}]+)\\}`))?.[1];
    expect(block).toBeDefined();
    const colors = Object.fromEntries(
      Array.from((block ?? "").matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi), ([, name, hex]) => [
        name,
        hex,
      ]),
    );
    const pairs = [
      ["foreground", "background"],
      ["card-foreground", "card"],
      ["popover-foreground", "popover"],
      ["primary-foreground", "primary"],
      ["secondary-foreground", "secondary"],
      ["accent-foreground", "accent"],
      ["sidebar-foreground", "sidebar"],
      ...["background", "card", "muted", "accent", "secondary", "popover", "sidebar"].map(
        (surface) => ["muted-foreground", surface],
      ),
    ];
    for (const [foreground, background] of pairs) {
      expect(
        contrast(colors[foreground], colors[background]),
        `${foreground}/${background}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
