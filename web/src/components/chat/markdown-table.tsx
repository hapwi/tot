// Adapted from T3 Code's MarkdownTable and chat table styles (MIT; vendor/t3/LICENSE),
// reference revision 2c592a1086ff593293358529a1975dde308edeaf.
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

/**
 * Tables read as part of the reply: open rows with hairline separators, cells that wrap instead
 * of cutting text off, and a copy control that appears over the corner without reserving space.
 * Only a table wider than the reply scrolls sideways.
 */
export function MarkdownTable({
  children,
  source,
  ...props
}: ComponentProps<"table"> & { source?: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );
  const copy = async () => {
    if (!source) return;
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      setError(null);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1200);
    } catch {
      setError("Couldn't copy the table. Select its text to copy it.");
    }
  };
  return (
    <div className="tot-markdown-table group/table relative min-w-0 max-w-full">
      <div
        className="max-w-full overflow-x-auto overscroll-x-contain"
        tabIndex={0}
        role="region"
        aria-label="Table"
      >
        <table {...props}>{children}</table>
      </div>
      {source && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={copied ? "Table copied" : "Copy table as Markdown"}
          title={copied ? "Copied" : "Copy table as Markdown"}
          onClick={() => void copy()}
          className="absolute top-1.5 right-0 bg-background text-muted-foreground opacity-0 shadow-[-12px_0_12px_var(--background)] transition-opacity duration-150 group-focus-within/table:opacity-100 group-hover/table:opacity-100 motion-reduce:transition-none [@media(hover:none)]:hidden"
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
