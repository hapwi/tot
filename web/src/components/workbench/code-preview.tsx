import { useEffect, useMemo, useRef, useState } from "react";
import { parsePatchFiles, type CodeViewItem } from "@pierre/diffs";
import {
  CodeView,
  WorkerPoolContextProvider,
  type CodeViewHandle,
  type CodeViewReactOptions,
} from "@pierre/diffs/react";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import { Copy, WrapText } from "@/components/icons";

import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { usePreferences } from "@/components/preferences";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useWordWrap } from "./word-wrap";

const themes = { light: "github-light", dark: "github-dark" } as const;
const poolOptions = {
  workerFactory: () => new DiffsWorker(),
  poolSize: 2,
  totalASTLRUCacheSize: 48,
};
const highlighterOptions = {
  theme: themes,
  preferredHighlighter: "shiki-js",
  tokenizeMaxLineLength: 1000,
} as const;

// Pierre owns row measurements. These rules constrain width without imposing row heights.
const viewerCSS = `
:host {
  --diffs-font-family: var(--font-mono);
  --diffs-font-size: 12px;
  --diffs-line-height: 20px;
  --diffs-bg: var(--background);
  --diffs-fg: var(--foreground);
  --diffs-fg-number-override: var(--muted-foreground);
  --diffs-bg-context-override: var(--background);
  --diffs-bg-separator-override: var(--muted);
  --diffs-addition-color-override: var(--tot-settled);
  --diffs-deletion-color-override: var(--destructive);
}
[data-overflow="wrap"] { --diffs-code-grid: var(--diffs-grid-number-column-width) minmax(0, 1fr); }
[data-overflow="wrap"] [data-line] { min-width: 0; overflow-wrap: anywhere; }
`;

type SourceProps = {
  kind: "source";
  path: string;
  text: string;
  label: string;
  revealLine?: number | null;
};
type DiffProps = { kind: "diff"; path: string; diff: string; label: string };
type PreviewProps = SourceProps | DiffProps;

// Controlled CodeView items require a new numeric version when their contents change.
let itemVersion = 0;

function sourceItem(path: string, text: string, rawDiff = false): CodeViewItem<undefined> {
  return {
    type: "file",
    id: path,
    version: ++itemVersion,
    file: { name: path, contents: text, ...(rawDiff ? { lang: "diff" as const } : {}) },
  };
}

function diffItems(path: string, diff: string): CodeViewItem<undefined>[] {
  try {
    const files = parsePatchFiles(diff, { throwOnError: true }).flatMap((patch) => patch.files);
    if (files.some((file) => file.hunks.length))
      return files.map((fileDiff, index) => ({
        type: "diff",
        id: `${path}:${index}`,
        version: ++itemVersion,
        fileDiff,
      }));
  } catch {
    /* Shortened or metadata-only patches remain readable as virtualized raw text. */
  }
  return [sourceItem(path, diff, true)];
}

export default function CodePreview(props: PreviewProps) {
  const text = props.kind === "source" ? props.text : props.diff;
  const items = useMemo(
    () => (props.kind === "source" ? [sourceItem(props.path, text)] : diffItems(props.path, text)),
    [props.kind, props.path, text],
  );
  const revealLine = props.kind === "source" ? props.revealLine : null;
  const viewer = useRef<CodeViewHandle<undefined, undefined>>(null);
  const [wrap, setWrap] = useWordWrap();
  const { prefs } = usePreferences();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const dark = prefs.theme === "dark" || (prefs.theme !== "light" && systemDark);
  // A copy result belongs to the text it copied; new text reads as idle.
  const [copy, setCopy] = useState<{ text: string; state: "copied" | "failed" } | null>(null);
  const copyState = copy?.text === text ? copy.state : "idle";

  const options = useMemo<CodeViewReactOptions<undefined, undefined>>(
    () => ({
      theme: themes,
      themeType: dark ? "dark" : "light",
      preferredHighlighter: "shiki-js",
      overflow: wrap ? "wrap" : "scroll",
      diffStyle: "unified",
      diffIndicators: "classic",
      lineDiffType: "word",
      hunkSeparators: "line-info-basic",
      disableFileHeader: true,
      unsafeCSS: viewerCSS,
    }),
    [dark, wrap],
  );

  useEffect(() => {
    if (revealLine == null) return;
    const lineNumber = Math.max(1, Math.min(Math.trunc(revealLine), text.split("\n").length));
    viewer.current?.scrollTo({
      type: "line",
      id: items[0].id,
      lineNumber,
      align: "center",
      behavior: "instant",
    });
  }, [items, revealLine, text]);

  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(null), 2000);
    return () => clearTimeout(timer);
  }, [copy]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b px-2 py-1">
        <Toggle
          size="sm"
          pressed={wrap}
          onPressedChange={setWrap}
          aria-label={wrap ? "Disable word wrap" : "Enable word wrap"}
          title={wrap ? "Disable word wrap" : "Enable word wrap"}
        >
          <WrapText data-icon="inline-start" />
          Wrap text
        </Toggle>
        <Button
          variant="ghost"
          size="sm"
          aria-label={props.kind === "source" ? "Copy file contents" : "Copy diff"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopy({ text, state: "copied" });
            } catch {
              setCopy({ text, state: "failed" });
            }
          }}
        >
          <Copy data-icon="inline-start" />
          {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy"}
        </Button>
        <span role="status" className="sr-only">
          {copyState === "copied"
            ? "Copied to clipboard."
            : copyState === "failed"
              ? "Could not copy to clipboard."
              : ""}
        </span>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkerPoolContextProvider
          poolOptions={poolOptions}
          highlighterOptions={highlighterOptions}
        >
          <CodeView
            ref={viewer}
            items={items}
            options={options}
            containerRef={(node) => {
              if (!node) return;
              node.tabIndex = 0;
              node.setAttribute("role", "region");
              node.setAttribute("aria-label", props.label);
            }}
            className="focus-ring-inset min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-background"
          />
        </WorkerPoolContextProvider>
      </div>
    </div>
  );
}
