import type { CSSProperties } from "react";

import { MonitorIcon, MoonIcon, SunIcon } from "@/components/icons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Theme } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  appThemeLabels,
  bundledThemes,
  totBotBackgrounds,
  type AppThemeId,
  type AppThemePair,
} from "../../../src/shared/app-themes.ts";

const selectableThemes = ["tot-bot", "t3-code", "t3-chat"] as const;

type Mode = "light" | "dark";
type PreviewColors = {
  canvas: string;
  sidebar: string;
  surface: string;
  border: string;
  text: string;
  messageSurface: string;
  accent: string;
  messageAction: string;
};

/** Tot Bot's swatch follows the companion colour, which is the accent Tot's own look uses. */
const totBotPreview: Record<Mode, PreviewColors> = {
  light: {
    ...totBotBackgrounds.light,
    surface: "#ffffff",
    border: "#e5e5e5",
    text: "#262626",
    messageSurface: "#f5f5f5",
    accent: "var(--tot-accent)",
    messageAction: "#262626",
  },
  dark: {
    ...totBotBackgrounds.dark,
    surface: "#262626",
    border: "#404040",
    text: "#e5e5e5",
    messageSurface: "#262626",
    accent: "var(--tot-accent)",
    messageAction: "#e5e5e5",
  },
};

export function themePreviewColors(id: AppThemeId, mode: Mode): PreviewColors {
  return id === "tot-bot" ? totBotPreview[mode] : bundledThemes[id][mode];
}

// The blurred swatch is T3 Code's theme preview circle (packages/shared/src/themePreview.ts and
// apps/web/src/components/settings/ThemePreviewCircles.tsx, MIT, see backend/LICENSE).
const swatchSpecs = {
  light: { base: "#ffffff", accent: [72, 22], action: [18, 82], middleOpacity: 72 },
  dark: { base: "#09090b", accent: [28, 78], action: [82, 18], middleOpacity: 62 },
} as const;

function swatchStyle(colors: PreviewColors, mode: Mode): CSSProperties {
  const spec = swatchSpecs[mode];
  return {
    backgroundColor: `color-mix(in oklab, ${colors.canvas} 80%, ${spec.base})`,
    backgroundImage: [
      `radial-gradient(circle at ${spec.accent[0]}% ${spec.accent[1]}% in oklab, ${colors.accent} 0%, color-mix(in oklab, ${colors.accent} ${spec.middleOpacity}%, transparent) 28%, transparent 58%)`,
      `radial-gradient(circle at ${spec.action[0]}% ${spec.action[1]}% in oklab, color-mix(in oklab, ${colors.messageAction} 45%, transparent) 0%, transparent 55%)`,
    ].join(", "),
    filter: "blur(3px)",
    transform: "scale(1.1)",
  };
}

function Swatch({ id, mode, picked }: { id: AppThemeId; mode: Mode; picked: boolean }) {
  const Icon = mode === "light" ? SunIcon : MoonIcon;
  return (
    <>
      <span
        className={cn(
          "relative block size-11 overflow-hidden rounded-full",
          mode === "dark"
            ? "shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14),0_1px_2px_rgb(0_0_0/0.18)]"
            : "shadow-[inset_0_0_0_1px_rgb(0_0_0/0.10),0_1px_2px_rgb(0_0_0/0.08)]",
        )}
      >
        <span
          className="absolute inset-0 rounded-full"
          style={swatchStyle(themePreviewColors(id, mode), mode)}
        />
      </span>
      {picked && (
        <>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_0_0_1px_var(--ring)]"
          />
          <span
            aria-hidden
            className="absolute right-0 bottom-0 flex size-4.5 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm"
          >
            <Icon className="size-2.5" />
          </span>
        </>
      )}
    </>
  );
}

const pickModes = ["light", "dark"] as const;

/**
 * Every theme as a card, as in T3 Code: choosing a card uses it for light and dark; choosing one
 * of its swatches uses it for that appearance only. Changes apply at once.
 */
export function ThemeLibrary({
  value,
  onChange,
}: {
  value: AppThemePair;
  onChange: (next: AppThemePair) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Themes"
      className="grid w-full grid-cols-[repeat(auto-fill,minmax(min(100%,8rem),1fr))] gap-2"
    >
      {selectableThemes.map((id) => {
        const label = appThemeLabels[id];
        const both = value.light === id && value.dark === id;
        const useBoth = () => onChange({ light: id, dark: id });
        return (
          <div
            key={id}
            role="group"
            aria-label={label}
            data-theme-card={id}
            onClick={useBoth}
            className={cn(
              "tot-card tot-card-interactive flex min-w-0 cursor-pointer flex-col rounded-xl transition-colors",
              both && "border-ring bg-accent/30 hover:border-ring",
            )}
          >
            <span className="flex items-center justify-center gap-1 px-3 pt-3 pb-1">
              {pickModes.map((mode) => {
                const picked = value[mode] === id;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-label={`Use ${label} for ${mode} mode${picked ? ", currently used" : ""}`}
                    title={`Use for ${mode} mode only`}
                    aria-pressed={picked}
                    onClick={(event) => {
                      event.stopPropagation();
                      onChange({ ...value, [mode]: id });
                    }}
                    className="relative flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <Swatch id={id} mode={mode} picked={picked} />
                  </button>
                );
              })}
            </span>
            <button
              type="button"
              aria-label={`Use ${label} for light and dark${id === "tot-bot" ? ", default" : ""}`}
              aria-pressed={both}
              onClick={(event) => {
                event.stopPropagation();
                useBoth();
              }}
              className="mx-2 mt-1 mb-2 flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1 py-1 text-ui-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span className="truncate">{label}</span>
              {id === "tot-bot" && (
                <span className="shrink-0 font-normal text-muted-foreground">Default</span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

const modes: { value: Theme; label: string; icon: typeof SunIcon }[] = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];

/** Light, dark or system, each previewed in the theme it shows. System is split. */
export function ThemeModePicker({
  value,
  palettes,
  onChange,
}: {
  value: Theme;
  palettes: AppThemePair;
  onChange: (mode: Theme) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      spacing={2}
      value={value}
      onValueChange={(next) => next && onChange(next as Theme)}
      aria-label="Appearance mode"
      className="grid w-full grid-cols-3"
    >
      {modes.map(({ value: mode, label, icon: Icon }) => (
        <ToggleGroupItem
          key={mode}
          value={mode}
          aria-label={mode === "system" ? "System, follows your device" : label}
          className="tot-card tot-card-interactive h-auto min-w-0 flex-col items-stretch gap-0 overflow-hidden rounded-xl! p-0 hover:bg-card data-[state=on]:border-ring data-[state=on]:bg-card data-[state=on]:hover:border-ring"
        >
          <span aria-hidden className="flex h-16 w-full sm:h-20">
            {mode === "system" ? (
              <>
                <Wireframe colors={themePreviewColors(palettes.light, "light")} />
                <Wireframe colors={themePreviewColors(palettes.dark, "dark")} />
              </>
            ) : (
              <Wireframe colors={themePreviewColors(palettes[mode], mode)} />
            )}
          </span>
          <span className="flex min-w-0 items-center justify-center gap-1.5 border-t px-2 py-2 text-ui-xs font-medium">
            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{label}</span>
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** A miniature of the app: sidebar frame, a reply line, a sent message and the composer. */
function Wireframe({ colors }: { colors: PreviewColors }) {
  return (
    <span className="flex min-w-0 flex-1" style={{ backgroundColor: colors.sidebar }}>
      <span className="w-[14%] shrink-0" />
      <span
        className="my-1.5 mr-1.5 flex min-w-0 flex-1 flex-col justify-end gap-1 rounded-md p-1.5"
        style={{ backgroundColor: colors.canvas }}
      >
        <span
          className="h-1 w-3/5 rounded-full opacity-30"
          style={{ backgroundColor: colors.text }}
        />
        <span
          className="ml-auto h-2.5 w-2/5 rounded-[4px]"
          style={{ backgroundColor: colors.messageSurface }}
        />
        <span
          className="flex h-3.5 items-center justify-end rounded-[5px] border px-0.5"
          style={{ backgroundColor: colors.surface, borderColor: colors.border }}
        >
          <span className="size-2 rounded-full" style={{ backgroundColor: colors.messageAction }} />
        </span>
      </span>
    </span>
  );
}
