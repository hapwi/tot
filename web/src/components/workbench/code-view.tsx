import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { MessageSquarePlus } from "@/components/icons";
import { cn } from "@/lib/utils";
import { getJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { SurfaceState } from "./surface-state";

const CodePreview = lazy(() => import("./code-preview"));
const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

/** Fetches JSON, ignoring any response that is not for the latest url. */
export function useWorkbenchJson<T>(url: string | null, cacheForMs = 0) {
  const [reloads, setReloads] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; error?: string } | null>(null);
  const cache = useRef<Map<string, { data: T; expires: number }> | null>(null);
  const key = url === null ? null : `${reloads}:${url}`;
  useEffect(() => {
    if (url === null || key === null) return;
    if (cacheForMs > 0) {
      const saved = cache.current?.get(url);
      if (saved && saved.expires > Date.now()) {
        setState({ key, data: saved.data });
        return;
      }
    }
    let stale = false;
    getJson<T>(url)
      .then((data) => {
        if (stale) return;
        if (cacheForMs > 0) {
          cache.current ??= new Map();
          cache.current.set(url, { data, expires: Date.now() + cacheForMs });
        }
        setState({ key, data });
      })
      .catch((error: unknown) => {
        if (!stale)
          setState({ key, error: error instanceof Error ? error.message : "The request failed." });
      });
    return () => {
      stale = true;
    };
  }, [url, key, cacheForMs]);
  const current = key !== null && state?.key === key ? state : null;
  return {
    data: current?.data,
    error: current?.error,
    loading: key !== null && !current,
    reload: () => {
      if (url !== null) cache.current?.delete(url);
      setReloads((count) => count + 1);
    },
  };
}

export function Loading() {
  return <SurfaceState kind="loading" />;
}
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <SurfaceState kind="error" message={message} onRetry={onRetry} />;
}
export function Notice({ children }: { children: ReactNode }) {
  return <SurfaceState kind="limited">{children}</SurfaceState>;
}

export function ReferenceButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className={cn("text-ui", focusRing)} onClick={onClick}>
      <MessageSquarePlus data-icon="inline-start" />
      Reference in message
    </Button>
  );
}

type RowProps = { tabIndex: 0 | -1; onFocus: () => void; "data-roving": "" };

/** A plain list whose rows are buttons with one tab stop and arrow-key movement. */
export function RovingList<T>({
  items,
  label,
  itemKey,
  renderItem,
  onParent,
}: {
  items: readonly T[];
  label: string;
  itemKey: (item: T) => string;
  renderItem: (item: T, row: RowProps) => ReactNode;
  onParent?: () => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState(0);
  const current = Math.min(active, items.length - 1);

  useEffect(() => {
    // Opening a folder unmounts the focused row; hand focus to the new list.
    if (document.activeElement === document.body)
      listRef.current?.querySelector<HTMLElement>("[data-roving]")?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (onParent && (event.key === "Backspace" || (event.altKey && event.key === "ArrowUp"))) {
      event.preventDefault();
      onParent();
      return;
    }
    if (event.altKey) return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-roving]") ?? []);
    const index = rows.findIndex((row) => row === document.activeElement);
    if (index < 0) return;
    const target =
      event.key === "ArrowDown"
        ? index + 1
        : event.key === "ArrowUp"
          ? index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, target))]?.focus();
  };

  return (
    <ul
      ref={listRef}
      aria-label={label}
      className="flex flex-col gap-px p-1.5"
      onKeyDown={onKeyDown}
    >
      {items.map((item, index) => (
        <li key={itemKey(item)}>
          {renderItem(item, {
            tabIndex: index === current ? 0 : -1,
            onFocus: () => setActive(index),
            "data-roving": "",
          })}
        </li>
      ))}
    </ul>
  );
}

export function SourceView(props: {
  text: string;
  path: string;
  label: string;
  revealLine?: number | null;
}) {
  return (
    <Suspense fallback={<Loading />}>
      <CodePreview kind="source" {...props} />
    </Suspense>
  );
}

export function DiffView(props: { diff: string; path: string; label: string }) {
  return (
    <Suspense fallback={<Loading />}>
      <CodePreview kind="diff" {...props} />
    </Suspense>
  );
}
