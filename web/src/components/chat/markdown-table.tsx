// Adapted from T3 Code's MarkdownTable and chat table styles (MIT; vendor/t3/LICENSE),
// reference revision 2c592a1086ff593293358529a1975dde308edeaf.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { CheckIcon, CopyIcon, WrapTextIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

export function MarkdownTable({
  children,
  source,
  ...props
}: ComponentProps<"table"> & { source?: string }) {
  const container = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [wrapped, setWrapped] = useState(false);
  const [clipped, setClipped] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measure = useCallback(() => {
    if (!container.current || !table.current) return;
    const prior = container.current.dataset.wrapped;
    const scroll = container.current.scrollLeft;
    container.current.dataset.wrapped = "false";
    const cells = [...table.current.rows].flatMap((row) => [...row.cells]);
    const hasClipped = cells.some((cell) => cell.scrollWidth > cell.clientWidth);
    container.current.dataset.wrapped = prior;
    container.current.scrollLeft = scroll;
    setClipped(hasClipped);
  }, []);
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    if (!table.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(table.current);
    return () => observer.disconnect();
  }, [measure]);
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
    <div className="tot-markdown-table group/table min-w-0 max-w-full">
      <div
        ref={container}
        data-wrapped={wrapped}
        className="max-w-full overflow-x-auto overscroll-x-contain rounded-lg border border-border/60"
        tabIndex={0}
        role="region"
        aria-label="Table"
      >
        <table ref={table} {...props}>
          {children}
        </table>
      </div>
      {(clipped || source) && (
        <div className="mt-1 flex items-center justify-between opacity-0 transition-opacity duration-150 group-focus-within/table:opacity-100 group-hover/table:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
          {clipped ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={wrapped ? "Keep table cells on one line" : "Wrap table cells"}
              aria-pressed={wrapped}
              title={wrapped ? "Keep cells on one line" : "Wrap cells"}
              onClick={() => setWrapped((value) => !value)}
            >
              <WrapTextIcon />
            </Button>
          ) : (
            <span />
          )}
          {source && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copied ? "Table copied" : "Copy table as Markdown"}
              title={copied ? "Copied" : "Copy table as Markdown"}
              onClick={() => void copy()}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
