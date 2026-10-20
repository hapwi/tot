import { useEffect, useState } from "react";
import { getJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { SurfaceHeader } from "./surface-header";
import { SurfaceState } from "./surface-state";
import { useSurfaceActive } from "./surface-active";

type Event = {
  itemId: string;
  position: number;
  title: string;
  status?: string;
  createdAt?: string;
};
type Page = {
  status: string;
  items: Event[];
  historyBefore?: number | null;
  nextPosition?: number | null;
};
export function CoordinatorActivity({
  workId,
  onConversation,
}: {
  workId: string;
  onConversation: () => void;
}) {
  const active = useSurfaceActive();
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!active) return;
    let stale = false,
      busy = false;
    const read = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const next = await getJson<Page>(
          `/api/coordinator/activity?workId=${encodeURIComponent(workId)}`,
        );
        if (!stale) {
          setPage((current) =>
            current
              ? {
                  ...next,
                  historyBefore: current.historyBefore,
                  items: [
                    ...current.items.filter(
                      (item) => !next.items.some((fresh) => fresh.itemId === item.itemId),
                    ),
                    ...next.items,
                  ].slice(-300),
                }
              : next,
          );
          setError(null);
        }
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : "Tot activity is unavailable.");
      } finally {
        busy = false;
      }
    };
    void read();
    const timer = setInterval(read, 5000);
    window.addEventListener("focus", read);
    return () => {
      stale = true;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [workId, active, retry]);
  const older = async () => {
    try {
      const next = await getJson<Page>(
        `/api/coordinator/activity?workId=${encodeURIComponent(workId)}&beforePosition=${page?.historyBefore}`,
      );
      setPage((current) =>
        current
          ? {
              ...current,
              items: [
                ...next.items,
                ...current.items.filter(
                  (item) => !next.items.some((old) => old.itemId === item.itemId),
                ),
              ],
              historyBefore: next.historyBefore,
            }
          : next,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Older activity is unavailable.");
    }
  };
  return (
    <section
      data-work-area-ready={Boolean(page && !error)}
      className="flex h-full min-h-0 flex-col"
    >
      <SurfaceHeader
        title="Tot activity"
        actions={
          <Button variant="ghost" size="sm" onClick={onConversation}>
            Return to conversation
          </Button>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p className="text-xs text-muted-foreground">
          Public activity for this request. Your conversation and composer remain in Tot.
        </p>
        {error ? (
          <SurfaceState kind="error" message={error} onRetry={() => setRetry((n) => n + 1)} />
        ) : !page ? (
          <SurfaceState kind="loading" />
        ) : (
          <>
            {page.historyBefore != null && (
              <Button variant="ghost" size="sm" onClick={() => void older()}>
                Earlier activity
              </Button>
            )}
            <p className="text-xs text-muted-foreground">{page.status}</p>
            {!page.items.length && (
              <p className="text-sm text-muted-foreground">
                No public work activity in this window.
              </p>
            )}
            <ul className="flex flex-col gap-2">
              {page.items.map((item) => (
                <li key={item.itemId} className="flex flex-wrap items-baseline gap-2 text-sm">
                  <span>{item.title}</span>
                  <span className="text-xs text-muted-foreground">{item.status}</span>
                  {item.createdAt && (
                    <time
                      className="ml-auto text-xs text-muted-foreground"
                      dateTime={item.createdAt}
                    >
                      {new Date(item.createdAt).toLocaleTimeString()}
                    </time>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
