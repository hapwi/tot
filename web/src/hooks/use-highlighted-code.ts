import * as React from "react";

import type { loadHighlighter } from "@/lib/highlighter";

type Highlighter = Awaited<ReturnType<typeof loadHighlighter>>;
type Done = {
  highlighter: Highlighter;
  text: string;
  lines: React.ReactNode[];
  state?: Parameters<NonNullable<Highlighter>["highlight"]>[1];
};

/**
 * Highlights code for chat blocks. While the code streams, only the new complete lines are
 * tokenized, starting from the grammar state of the last one. Nothing here sets state during render:
 * the highlighter loads in an effect, and the line cache is derived in a memo.
 */
export function useHighlightedCode(value: string, language: string) {
  // A trailing newline would render as an extra empty line.
  const code = value.endsWith("\n") ? value.slice(0, -1) : value;
  const [loaded, setLoaded] = React.useState<{ language: string; highlighter: Highlighter } | null>(
    null,
  );
  const highlighter = loaded?.language === language ? loaded.highlighter : null;

  React.useEffect(() => {
    let cancelled = false;
    import("@/lib/highlighter")
      .then(({ loadHighlighter }) => loadHighlighter(language))
      .then((next) => {
        if (!cancelled) setLoaded({ language, highlighter: next });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [language]);

  // The complete lines tokenized so far. The cache only ever moves forward for the same highlighter.
  const done = React.useRef<Done>({ highlighter: null, text: "", lines: [] });

  const highlighted = React.useMemo(() => {
    if (!highlighter) return { lines: code.split("\n"), next: done.current };

    let next = done.current;
    if (next.highlighter !== highlighter || !code.startsWith(next.text))
      next = { highlighter, text: "", lines: [] };

    const end = code.lastIndexOf("\n") + 1;
    if (end > next.text.length) {
      const result = highlighter.highlight(code.slice(next.text.length, end - 1), next.state);
      next = {
        highlighter,
        text: code.slice(0, end),
        lines: [...next.lines, ...result.lines],
        state: result.state,
      };
    }

    // The last line is still being written, so it is tokenized every time.
    const tail = code.slice(end);
    return { next, lines: [...next.lines, highlighter.highlight(tail, next.state).lines[0]] };
  }, [code, highlighter]);
  React.useLayoutEffect(() => {
    done.current = highlighted.next;
  }, [highlighted.next]);
  return highlighted.lines;
}
