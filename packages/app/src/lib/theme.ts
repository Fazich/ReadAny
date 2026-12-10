import { setTheme as setTauriTheme } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Coffee, Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

export const THEME_PREFERENCES = ["system", "light", "dark", "oled", "sepia"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = Exclude<ThemePreference, "system">;

export const THEME_OPTIONS = {
  system: { icon: Monitor, swatch: "linear-gradient(90deg, #faf9f5 50%, #1c1c1e 50%)" },
  light: { icon: Sun, swatch: "#faf9f5" },
  dark: { icon: Moon, swatch: "#1c1c1e" },
  oled: { icon: Moon, swatch: "#000000" },
  sepia: { icon: Coffee, swatch: "#f0e6d2" },
} satisfies Record<ThemePreference, { icon: typeof Sun; swatch: string }>;

export const STORAGE_KEY = "readany-theme";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  return preference === "system" ? (prefersDark ? "dark" : "light") : preference;
}

function readStoredTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return THEME_PREFERENCES.find((preference) => preference === saved) ?? "system";
  } catch {
    return "system";
  }
}

function prefersSystemDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(MEDIA_QUERY).matches
  );
}

let preference = readStoredTheme();
let resolvedTheme = resolveTheme(preference, prefersSystemDark());
const listeners = new Set<() => void>();

export function getThemePreference(): ThemePreference {
  return preference;
}

export function getResolvedTheme(): ResolvedTheme {
  return resolvedTheme;
}

function getSnapshot() {
  return {
    preference,
    resolvedTheme,
    isDark: resolvedTheme === "dark" || resolvedTheme === "oled",
    setPreference: applyThemePreference,
  };
}

let snapshot = getSnapshot();

function publish(nextTheme: ResolvedTheme) {
  resolvedTheme = nextTheme;
  document.documentElement.setAttribute("data-theme", resolvedTheme);
  if (snapshot.preference === preference && snapshot.resolvedTheme === resolvedTheme) return;
  snapshot = getSnapshot();
  for (const listener of listeners) listener();
}

async function readSystemTheme() {
  if (isTauri()) {
    const nativeTheme = await getCurrentWindow()
      .theme()
      .catch(() => null);
    if (nativeTheme) return nativeTheme;
  }
  return resolveTheme("system", prefersSystemDark());
}

let nativeUpdates = Promise.resolve();
let preferenceRevision = 0;
let systemRevision = 0;
let clearingOverride = false;

function updateTheme(next: ThemePreference) {
  preference = next;
  const revision = ++preferenceRevision;
  const native = isTauri();
  clearingOverride = native && next === "system";
  publish(clearingOverride ? resolvedTheme : resolveTheme(next, prefersSystemDark()));
  if (!native) return Promise.resolve();

  // Serialize native changes so the last selection also wins in WebView2.
  nativeUpdates = nativeUpdates.then(async () => {
    if (revision !== preferenceRevision) return;
    if (next === "system") {
      await setTauriTheme(null).catch(() => {});
      const systemTheme = await readSystemTheme();
      if (revision === preferenceRevision) {
        clearingOverride = false;
        publish(systemTheme);
      }
    } else {
      await setTauriTheme(next === "dark" || next === "oled" ? "dark" : "light").catch(() => {});
    }
  });
  return nativeUpdates;
}

export function applyThemePreference(next: ThemePreference): Promise<void> {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // The in-memory preference still applies when storage is unavailable.
  }
  return updateTheme(next);
}

let initialized = false;

export function initDesktopTheme() {
  if (initialized) return;
  initialized = true;
  void updateTheme(preference);

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    window.matchMedia(MEDIA_QUERY).addEventListener("change", async () => {
      if (preference !== "system" || clearingOverride) return;
      const revision = ++systemRevision;
      const activePreference = preferenceRevision;
      const systemTheme = await readSystemTheme();
      if (revision === systemRevision && activePreference === preferenceRevision) {
        publish(systemTheme);
      }
    });
  }
  if (isTauri()) {
    void getCurrentWindow()
      .onThemeChanged(({ payload }) => {
        if (preference !== "system" || clearingOverride) return;
        systemRevision++;
        publish(payload);
      })
      .catch(() => {});
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppTheme() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
