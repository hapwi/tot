import { htmlRenderTheme } from "../../backend/packages/shared/src/htmlRender.ts";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
} from "../../backend/packages/shared/src/themePalettes.ts";
import { bundledThemes, type AppThemeId } from "./app-themes.ts";

export function appHtmlRenderTheme(palette: AppThemeId, appearance: ThemeAppearance) {
  const colors = bundledThemes[palette][appearance];
  const defaults = appearance === "dark" ? T3_CODE_DARK_THEME_COLORS : T3_CODE_LIGHT_THEME_COLORS;
  return htmlRenderTheme(
    {
      ...defaults,
      ...colors,
      accentForeground: colors.messageActionForeground,
      codeBackground: colors.surface,
      codeForeground: colors.text,
    },
    appearance,
  );
}
