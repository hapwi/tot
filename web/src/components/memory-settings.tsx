import { useEffect, useMemo, useState } from "react";

import { BrainIcon, SearchIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsEmpty, SettingsSection } from "@/components/settings-layout";
import { SurfaceState } from "@/components/workbench/surface-state";
import { getJson, post, relativeTime } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { listMemory } from "../../../src/personal-memory";

type Memory = ReturnType<typeof listMemory>;
type Fact = Memory["facts"][number];
type Note = Memory["journal"][number];

const categoryLabel: Record<string, string> = {
  profile: "About you",
  preference: "Preference",
  decision: "Decision",
  commitment: "Commitment",
  project: "Project fact",
};
const noteLabel: Record<string, string> = {
  result: "Worker result",
  observation: "Observation",
  unfinished: "Unfinished",
  decision: "Decision",
  commitment: "Commitment",
  project: "Project fact",
  preference: "Preference",
  profile: "About you",
};

/** Everything Tot has learned, where it came from, and the controls to correct or forget it. */
export function MemorySettings({ active }: { active: boolean }) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    getJson<Memory>("/api/memory/facts")
      .then((value) => current && setMemory(value))
      .catch((failure: unknown) =>
        current && setError(failure instanceof Error ? failure.message : "Memory couldn’t load."),
      );
    return () => {
      current = false;
    };
  }, [active, reloads]);
  const reload = () => setReloads((value) => value + 1);
  const act = async (path: string, body: unknown) => {
    setError(null);
    try {
      await post(path, body);
      reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That change wasn’t saved.");
    }
  };
  const needle = query.trim().toLowerCase();
  const scopes = useMemo(() => {
    if (!memory) return [];
    const match = (text: string) => !needle || text.toLowerCase().includes(needle);
    return memory.scopes
      .map((scope) => ({
        ...scope,
        facts: memory.facts.filter((fact) => fact.scope === scope.id && match(`${fact.value} ${fact.key}`)),
        notes: memory.journal
          .filter(
            (note) =>
              note.scope === scope.id &&
              ["result", "observation", "unfinished"].includes(note.kind) &&
              match(note.text),
          )
          .slice(0, 12),
      }))
      .filter((scope) => scope.facts.length || scope.notes.length);
  }, [memory, needle]);

  if (!memory && error) return <SurfaceState kind="error" message={error} onRetry={reload} />;
  if (!memory) return <SurfaceState kind="loading" label="Loading memory…" />;
  return (
    <>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Tot learns your preferences and each project’s direction from your conversations and from
        finished work. Workers and project bots start with what’s relevant. Everything stays on this
        host. Edit anything that’s wrong, or forget it.
      </p>
      <label className="flex h-9 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-sm focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
        <SearchIcon aria-hidden className="size-4 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search what Tot remembers"
          aria-label="Search memory"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
      </label>
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      {scopes.length === 0 ? (
        <SettingsEmpty
          icon={<BrainIcon />}
          title={needle ? "Nothing matches" : "Nothing learned yet"}
          description={
            needle
              ? "Try another word."
              : "Tell Tot how you like work done, or what a project is aiming for, and it will show up here."
          }
        />
      ) : (
        scopes.map((scope) => (
          <SettingsSection
            key={scope.id}
            title={scope.title}
            description={scope.id === "__workspace__" ? "Shared with every project" : "Shared with this project’s bot and workers"}
          >
            <ul className="divide-y divide-border">
              {scope.facts.map((fact) => (
                <FactRow
                  key={fact.key}
                  fact={fact}
                  onSave={(value) => act("/api/memory/fact", { projectId: fact.scope, key: fact.key, value })}
                  onForget={() => act("/api/memory/forget", { projectId: fact.scope, key: fact.key })}
                />
              ))}
              {scope.notes.map((note) => (
                <NoteRow key={note.id} note={note} onForget={() => act("/api/memory/journal/forget", { id: note.id })} />
              ))}
            </ul>
          </SettingsSection>
        ))
      )}
    </>
  );
}

function sourceText(fact: Fact) {
  if (fact.source?.reference === "settings:memory" || fact.source?.reference === "settings:general")
    return "Set by you in Settings";
  if (fact.source?.kind === "correction") return fact.source.quote ? `You corrected: “${fact.source.quote}”` : "You corrected this";
  if (fact.source?.kind === "user") return fact.source.quote ? `You said: “${fact.source.quote}”` : "From your messages";
  return "Noted by Tot";
}

function FactRow({
  fact,
  onSave,
  onForget,
}: {
  fact: Fact;
  onSave: (value: string) => Promise<void>;
  onForget: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(fact.value);
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(fact.value), [fact.value]);
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    await task();
    setBusy(false);
    setEditing(false);
  };
  return (
    <li className="group flex items-start gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[10px] font-medium",
              fact.category === "preference" || fact.category === "profile"
                ? "bg-primary/10 text-primary"
                : fact.category === "commitment"
                  ? "bg-(--tot-waiting)/12 text-(--tot-waiting)"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {categoryLabel[fact.category] ?? fact.category}
          </span>
          {fact.category === "commitment" && fact.status !== "open" && (
            <span className="text-[10px] text-muted-foreground capitalize">{fact.status}</span>
          )}
        </div>
        {editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (value.trim() && value.trim() !== fact.value) void run(() => onSave(value.trim()));
              else setEditing(false);
            }}
          >
            <Input
              autoFocus
              value={value}
              maxLength={3000}
              aria-label="Fact"
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setValue(fact.value);
                  setEditing(false);
                }
              }}
            />
            <Button type="submit" size="sm" disabled={busy}>
              Save
            </Button>
          </form>
        ) : (
          <button
            type="button"
            className="text-left text-sm leading-relaxed text-foreground hover:underline decoration-muted-foreground/40 underline-offset-4"
            title="Edit"
            onClick={() => setEditing(true)}
          >
            {fact.value}
          </button>
        )}
        <p className="truncate text-xs text-muted-foreground" title={sourceText(fact)}>
          {sourceText(fact)} · {relativeTime(fact.updatedAt)}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Forget ${fact.value}`}
        title="Forget"
        disabled={busy}
        className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => void run(onForget)}
      >
        <XIcon />
      </Button>
    </li>
  );
}

function NoteRow({ note, onForget }: { note: Note; onForget: () => Promise<void> }) {
  return (
    <li className="group flex items-start gap-3 px-4 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-xs text-muted-foreground">
          {noteLabel[note.kind] ?? note.kind} · {relativeTime(note.createdAt)}
        </p>
        <p className="line-clamp-3 text-sm leading-relaxed text-foreground/85">{note.text}</p>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Remove this note"
        title="Remove"
        className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => void onForget()}
      >
        <XIcon />
      </Button>
    </li>
  );
}
