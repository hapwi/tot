import * as React from "react";

import type { loadHighlighter } from "@/lib/highlighter";

type Highlighter = Awaited<ReturnType<typeof loadHighlighter>>;
const loadedHighlighters = new Map<string, Highlighter>();

type Done = {
  highlighter: Highlighter;
  text: string;
  lines: React.ReactNode[];
  state?: Parameters<NonNullable<Highlighter>["highlight"]>[1];
};

/**
 * Highlights code for chat blocks. While the code streams, only the new complete lines are
 * tokenized, starting from the grammar state of the last one. Cold grammar loading is deferred
 * until after first paint so plain text renders immediately without blocking the frame.
 */
export function useHighlightedCode(value: string, language: string) {
  // A trailing newline would render as an extra empty line.
  const code = value.endsWith("\n") ? value.slice(0, -1) : value;
  const cached = loadedHighlighters.get(language);
  const [loaded, setLoaded] = React.useState<{ language: string; highlighter: Highlighter } | null>(
    () => (cached !== undefined ? { language, highlighter: cached } : null),
  );
  const highlighter =
    loaded?.language === language
      ? loaded.highlighter
      : cached !== undefined
        ? cached
        : null;

  React.useEffect(() => {
    if (!language || loadedHighlighters.has(language)) return;
    let cancelled = false;
    const load = () => {
      if (cancelled) return;
      import("@/lib/highlighter")
        .then(({ loadHighlighter }) => loadHighlighter(language))
        .then((next) => {
          loadedHighlighters.set(language, next);
          if (!cancelled) setLoaded({ language, highlighter: next });
        })
        .catch(() => {});
    };
    let idleId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    if (typeof requestIdleCallback === "function") {
      idleId = requestIdleCallback(load, { timeout: 150 });
    } else {
      timerId = setTimeout(load, 0);
    }
    return () => {
      cancelled = true;
      if (idleId !== undefined && typeof cancelIdleCallback === "function")
        cancelIdleCallback(idleId);
      if (timerId !== undefined) clearTimeout(timerId);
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
