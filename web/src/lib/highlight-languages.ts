// The languages Tot can highlight. Each loads the first time it is used. Shared by the chat
// highlighter and the work area's highlight worker.
export const languages = {
  bash: () => import("shiki/langs/shellscript.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

export type LanguageName = keyof typeof languages;

export const aliases: Record<string, LanguageName> = {
  js: "javascript",
  md: "markdown",
  py: "python",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  ts: "typescript",
  yml: "yaml",
  zsh: "bash",
};

/** The listed language for a name or alias, "ansi", or null when it is not listed. */
export function resolveLanguage(language: string): LanguageName | "ansi" | null {
  const name = language.toLowerCase();
  if (name === "ansi") return name;
  if (name in languages) return name as LanguageName;
  return aliases[name] ?? null;
}

/** The light and dark themes, with a quieter comment color in dark mode. */
export const highlightThemes = () => [
  import("shiki/themes/github-light.mjs"),
  import("shiki/themes/github-dark.mjs").then(({ default: theme }) => ({
    ...theme,
    tokenColors: [
      ...(theme.tokenColors ?? []),
      {
        scope: ["comment", "punctuation.definition.comment", "string.comment"],
        settings: { foreground: "#9A9CA5" },
      },
    ],
  })),
];
