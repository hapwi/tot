import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { defaultPreferences, type Preferences } from "@/lib/api";
import { companionArt, companionColors } from "@/lib/companion";
import { useMediaQuery, useReducedMotion } from "@/hooks/use-media-query";

type PreferencesContextValue = {
  /** What the UI shows right now: saved preferences plus any unsaved preview. */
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
  const saved = useMemo(() => ({ ...defaultPreferences, ...savedInput }), [savedInput]);
  const prefs = useMemo(() => ({ ...saved, ...preview }), [saved, preview]);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const dark = prefs.theme === "dark" || (prefs.theme !== "light" && systemDark);

  useEffect(() => {
    const apply = () => {
      const root = document.documentElement;
      const background = dark ? "#18191c" : "#f7f9fc";
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
      // iOS's translucent status bar samples the page behind the fixed shell.
      root.style.backgroundColor = background;
      document.body.style.backgroundColor = background;
      document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
        meta.removeAttribute("media");
        meta.setAttribute("content", background);
      });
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
  }, [dark]);

  // index.html reads this before React loads, so a reload paints the saved look without a flash.
  useEffect(() => {
    localStorage.setItem(
      BOOT_KEY,
      JSON.stringify({ theme: saved.theme, color: saved.color, appearance: saved.appearance }),
    );
  }, [saved.theme, saved.color, saved.appearance]);

  useEffect(() => {
    document.documentElement.dataset.totColor = prefs.color;
  }, [prefs.color]);

  useEffect(() => {
    updateFavicon(prefs.appearance, prefs.color);
  }, [prefs.appearance, prefs.color]);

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

// The favicon is a still frame of the chosen mark, tinted like the companion.
let faviconJob = 0;
function updateFavicon(appearance: Preferences["appearance"], color: Preferences["color"]) {
  const job = ++faviconJob;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  const src = companionArt[appearance]?.src ?? companionArt.orbit.src;
  const image = new Image();
  image.onload = () => {
    if (job !== faviconJob) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      context.filter = companionColors[color].filter;
      context.drawImage(image, 0, 0, 64, 64);
      link.href = canvas.toDataURL("image/png");
    } catch {
      link.href = src;
    }
  };
  image.onerror = () => {
    if (job === faviconJob) link.href = src;
  };
  image.src = src;
}
