import { useEffect, useState } from "react";
import { BrainIcon, SearchIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsEmpty, SettingsSection } from "@/components/settings-layout";
import { SurfaceState } from "@/components/workbench/surface-state";
import { getJson, post, relativeTime } from "@/lib/api";
import type { memoryPage } from "../../../src/memory-settings";

type Page = ReturnType<typeof memoryPage>;
type Entry = Page["entries"][number];
type View = "current" | "review" | "history";
const labels: Record<string, string> = {
  profile: "About you",
  preference: "Preferences",
  decision: "Decisions",
  project: "Project direction",
  commitment: "Commitments",
  result: "Worker results",
  observation: "Observations",
  unfinished: "Unfinished work",
};
const tabs = { current: "Current", review: "Needs review", history: "History" };
const empty = {
  current: "No current memories here.",
  review: "All caught up. Conflicting facts and project memories older than 90 days appear here.",
  history: "Earlier versions, archived facts and work notes appear here.",
};

function Source({ source, date }: { source: Entry["source"]; date?: string }) {
  date = source?.recordedAt ?? date;
  const from = source?.reference.startsWith("settings:")
    ? "Set in Settings"
    : source?.kind === "correction"
      ? "Your correction"
      : source?.kind === "user"
        ? "Your message"
        : "Recorded by Tot";
  return (
    <div className="text-xs leading-relaxed text-muted-foreground">
      {from}
      {date && (
        <>
          {" "}
          ·{" "}
          <time dateTime={date} title={new Date(date).toLocaleString()}>
            {relativeTime(date)}
          </time>
        </>
      )}
      {source?.confirmedAt && <> · Confirmed {relativeTime(source.confirmedAt)}</>}
      {source?.quote && (
        <details>
          <summary className="cursor-pointer">Source message</summary>
          <blockquote className="my-1 border-l-2 border-border pl-2 whitespace-pre-wrap">
            {source.quote}
          </blockquote>
        </details>
      )}
    </div>
  );
}

function MemoryRow({
  entry,
  view,
  mutate,
}: {
  entry: Entry;
  view: View;
  mutate: (entry: Entry, action: string, value?: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: string, value?: string) => {
    setBusy(true);
    try {
      if (await mutate(entry, action, value)) setDraft(null);
    } finally {
      setBusy(false);
    }
  };
  const action = (name: string, label: string) => (
    <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void run(name)}>
      {label}
    </Button>
  );
  const proposal = entry.status === "proposal";
  const inactive = ["archived", "completed", "cancelled"].includes(entry.status);
  return (
    <li className="space-y-1.5 border-b border-border px-4 py-3 last:border-0">
      {proposal && (
        <div className="rounded-md bg-muted px-3 py-2">
          <p className="text-xs text-muted-foreground">Currently remembered</p>
          <p className="text-sm">{entry.currentValue}</p>
          <Source source={entry.currentSource} />
        </div>
      )}
      {proposal && <p className="text-xs text-muted-foreground">Suggested change</p>}
      {draft === null ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{entry.value}</p>
      ) : (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run("edit", draft.trim());
          }}
        >
          <Input
            aria-label="Memory text"
            autoFocus
            maxLength={3000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button size="sm" disabled={busy || !draft.trim()}>
            Save
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </form>
      )}
      <Source source={entry.source} date={entry.date} />
      {inactive && <span className="text-xs capitalize text-muted-foreground">{entry.status}</span>}
      {entry.status === "previous" && (
        <span className="text-xs text-muted-foreground">Previous version</span>
      )}
      <div className="flex flex-wrap gap-1">
        {proposal ? (
          <>
            {action("accept", "Use suggestion")}
            {action("dismiss", "Keep current")}
          </>
        ) : view === "history" ? (
          <>
            {inactive && action("restore", "Restore")}
            {(inactive || entry.status === "note") && action("forget", "Forget")}
          </>
        ) : (
          <>
            {view === "review" && action("confirm", "Still current")}
            {draft === null && (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setDraft(entry.value)}
              >
                Edit
              </Button>
            )}
            {entry.category === "commitment" &&
              entry.status === "open" &&
              action("complete", "Mark complete")}
            {action("archive", "Archive")}
            {action("forget", "Forget")}
          </>
        )}
      </div>
    </li>
  );
}

export function MemorySettings({ active }: { active: boolean }) {
  const [view, setView] = useState<View>("current");
  const [scope, setScope] = useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; data: Page } | null>(null);
  const [error, setError] = useState("");
  const path =
    "/api/memory/facts?" + new URLSearchParams({ view, scope, q: search, page: String(page) });
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
      setPage(0);
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setError("");
    getJson<Page>(path, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (!data.entries.length && page > 0) setPage(page - 1);
        else setResult({ path, data });
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : "Memory couldn’t load.");
      });
    return () => controller.abort();
  }, [active, path, page, version]);
  const data = result?.path === path ? result.data : null;
  const mutate = async (entry: Entry, action: string, value?: string) => {
    try {
      if (entry.status === "note") await post("/api/memory/journal/forget", { id: entry.id });
      else
        await post("/api/memory/fact", {
          action,
          value,
          projectId: entry.scope,
          key: entry.key,
          id: entry.id,
          date: entry.date,
          previousValue: entry.value,
          status: entry.status,
        });
      setVersion((n) => n + 1);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That change wasn’t saved.");
      return false;
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-lg bg-muted p-1">
          {(Object.keys(tabs) as View[]).map((tab) => (
            <Button
              key={tab}
              size="sm"
              variant={view === tab ? "secondary" : "ghost"}
              aria-pressed={view === tab}
              onClick={() => {
                setView(tab);
                setPage(0);
              }}
            >
              {tabs[tab]}
            </Button>
          ))}
        </div>
        <select
          aria-label="Memory scope"
          className="max-w-full rounded-md border border-border bg-background px-2 py-1 text-sm"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
            setPage(0);
          }}
        >
          <option value="">All projects and you</option>
          {result?.data.scopes.map((s) => (
            <option value={s.id} key={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      </div>
      <label className="flex h-9 items-center gap-2 rounded-lg border border-border px-3 focus-within:border-ring">
        <SearchIcon aria-hidden className="size-4 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search memory"
          placeholder={view === "history" ? "Search memory history" : "Search memory"}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none"
        />
      </label>
      {error && (
        <SurfaceState kind="error" message={error} onRetry={() => setVersion((n) => n + 1)} />
      )}
      {!data && !error && <SurfaceState kind="loading" label="Loading memory…" />}
      {data && !data.entries.length && (
        <SettingsEmpty
          icon={<BrainIcon />}
          title={search ? "Nothing matches" : tabs[view]}
          description={search ? "Try another word or project." : empty[view]}
        />
      )}
      {data?.scopes.map((s) => {
        const entries = data.entries.filter((e) => e.scope === s.id);
        if (!entries.length) return null;
        return (
          <SettingsSection key={s.id} title={s.title}>
            {Array.from(new Set(entries.map((e) => e.category))).map((category) => {
              const group = entries.filter((e) => e.category === category);
              const row = (e: Entry) => (
                <MemoryRow
                  key={JSON.stringify([e.status, e.id, e.date])}
                  entry={e}
                  view={view}
                  mutate={mutate}
                />
              );
              const compact = view === "current" && !search;
              return (
                <div key={category}>
                  <h4 className="border-y border-border bg-muted/40 px-4 py-1.5 text-xs font-medium">
                    {labels[category] ?? category}
                  </h4>
                  <ul>{(compact ? group.slice(0, 3) : group).map(row)}</ul>
                  {compact && group.length > 3 && (
                    <details className="px-4 py-2">
                      <summary className="cursor-pointer text-xs text-muted-foreground">
                        {group.length - 3} more
                      </summary>
                      <ul>{group.slice(3).map(row)}</ul>
                    </details>
                  )}
                </div>
              );
            })}
          </SettingsSection>
        );
      })}
      {data && (page > 0 || data.more) && (
        <div className="flex items-center justify-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={!page}
            onClick={() => setPage((n) => n - 1)}
          >
            Previous
          </Button>
          <span className="text-xs text-muted-foreground">Page {page + 1}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={!data.more}
            onClick={() => setPage((n) => n + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </>
  );
}
