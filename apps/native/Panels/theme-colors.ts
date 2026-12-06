import { bundledThemes } from "../../../src/shared/app-themes.ts";
import { appHtmlRenderTheme } from "../../../src/shared/visual-theme.ts";

// Convert the shared CSS roles to sRGB for SwiftUI. CSS Color 4 defines OKLab in linear sRGB.
function rgb(value: string): number {
  if (value.startsWith("#")) return Number.parseInt(value.slice(1), 16);
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.-]+)\)$/.exec(value);
  if (!match) throw new Error(`Unsupported native theme color ${value}`);
  const [, lightness, chroma, angle] = match.map(Number);
  const a = chroma * Math.cos((angle * Math.PI) / 180);
  const b = chroma * Math.sin((angle * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const byte = (linear: number) =>
    Math.round(
      255 *
        Math.max(
          0,
          Math.min(1, linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055),
        ),
    );
  return (
    byte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) * 65536 +
    byte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) * 256 +
    byte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}

export const nativeThemes = Object.fromEntries(
  (Object.keys(bundledThemes) as (keyof typeof bundledThemes)[]).map((id) => [
    id,
    {
      label: bundledThemes[id].label,
      ...Object.fromEntries(
        (["light", "dark"] as const).map((mode) => {
          const visualColors = Object.entries(appHtmlRenderTheme(id, mode).variables).filter(
            ([role]) => role !== "--radius" && !role.startsWith("--font-"),
          );
          const colors = [...Object.entries(bundledThemes[id][mode]), ...visualColors];
          return [mode, Object.fromEntries(colors.map(([role, value]) => [role, rgb(value)]))];
        }),
      ),
    },
  ]),
);
