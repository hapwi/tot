import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

import { defaultPreferences, type Preferences } from "@/lib/api";
import { devLook } from "@/lib/companion";
import { applyThemeCss } from "@/lib/theme-css";
import { resolveThemePair, themeBackground } from "../../../src/shared/app-themes.ts";
import { normalizeAppearance, normalizeColor } from "../../../src/shared/companion.ts";
import { useMediaQuery, useReducedMotion } from "@/hooks/use-media-query";

type PreferencesContextValue = {
  /** What the UI shows right now: saved preferences plus any unsaved preview (and the dev name). */
  prefs: Preferences;
  saved: Preferences;
  /** True when the OS asks for reduced motion; overrides the motion preference. */
  reducedMotion: boolean;
  /** Effective motion after the user's setting and the OS preference. */
  animate: boolean;
  setPreview: (preview: Partial<Preferences> | null) => void;
};

const BOOT_KEY = "tot:look";

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({
  saved: savedInput,
  children,
}: {
  saved: Partial<Preferences> | undefined;
  children: ReactNode;
}) {
  const [preview, setPreview] = useState<Partial<Preferences> | null>(null);
  const reducedMotion = useReducedMotion();
  // Older saved or served values (including retired appearance IDs) become a current choice at this boundary.
  const saved = useMemo(() => {
    const merged = { ...defaultPreferences, ...savedInput };
    const palettes = resolveThemePair(savedInput);
    return {
      ...merged,
      appearance: normalizeAppearance(merged.appearance),
      color: normalizeColor(merged.color),
      lightPalette: palettes.light,
      darkPalette: palettes.dark,
    };
  }, [savedInput]);
  // Saves merge into `saved`, so the development name is shown but never stored.
  const prefs = useMemo(
    () => ({ ...saved, ...preview, ...(devLook && { nickname: devLook.nickname }) }),
    [saved, preview],
  );
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const dark = prefs.theme === "dark" || (prefs.theme !== "light" && systemDark);

  const phone = useMediaQuery("(max-width: 639px)");
  const { lightPalette, darkPalette } = prefs;
  useLayoutEffect(() => {
    const apply = () => {
      const root = document.documentElement;
      const background = themeBackground(dark ? darkPalette : lightPalette, dark, phone);
      const switching = root.classList.contains("dark") !== dark ||
        root.dataset[dark ? "totDarkTheme" : "totLightTheme"] !== (dark ? darkPalette : lightPalette);
      if (switching) root.classList.add("tot-switching-theme");
      root.dataset.totLightTheme = lightPalette;
      root.dataset.totDarkTheme = darkPalette;
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
      // iOS's translucent status bar samples the page behind the fixed shell.
      root.style.backgroundColor = background;
      document.body.style.backgroundColor = background;
      if (switching) {
        // Commit the new colors with transitions disabled before restoring hover effects.
        void root.offsetWidth;
        root.classList.remove("tot-switching-theme");
      }
      document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
        meta.removeAttribute("media");
        meta.setAttribute("content", background);
      });
      document
        .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
        ?.setAttribute("content", dark ? "black-translucent" : "default");
      document
        .querySelector('link[rel="manifest"]')
        ?.setAttribute("href", dark ? "/manifest.webmanifest" : "/manifest-light.webmanifest");
    };
    apply();
    window.addEventListener("pageshow", apply);
    document.addEventListener("visibilitychange", apply);
    return () => {
      window.removeEventListener("pageshow", apply);
      document.removeEventListener("visibilitychange", apply);
    };
  }, [dark, phone, lightPalette, darkPalette]);

  // index.html reads this before React loads, so a reload paints the saved look without a flash.
  useEffect(() => {
    localStorage.setItem(
      BOOT_KEY,
      JSON.stringify({
        theme: saved.theme,
        lightPalette: saved.lightPalette,
        darkPalette: saved.darkPalette,
        color: saved.color,
        appearance: saved.appearance,
      }),
    );
  }, [saved.theme, saved.lightPalette, saved.darkPalette, saved.color, saved.appearance]);

  useEffect(() => {
    document.documentElement.dataset.totColor = devLook?.accent ?? prefs.color;
  }, [prefs.color]);

  useEffect(() => applyThemeCss(saved.themeCss), [saved.themeCss]);

  // Pause decorative activity effects while the page is hidden.
  useEffect(() => {
    const sync = () => {
      document.documentElement.toggleAttribute("data-tot-hidden", document.hidden);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  const value = useMemo(
    () => ({ prefs, saved, reducedMotion, animate: prefs.motion && !reducedMotion, setPreview }),
    [prefs, saved, reducedMotion],
  );
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences() {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error("usePreferences needs PreferencesProvider");
  return value;
}
