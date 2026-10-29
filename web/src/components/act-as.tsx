// Act As personas: Tot-only skills invoked with /<command>. Chat can create and edit them; so can this page.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ImageIcon,
  MaskTheaterIcon,
  MessageCircleIcon,
  PenLineIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "@/components/icons";
import { getJson, post } from "@/lib/api";
import { refreshPersonas } from "@/lib/act-as";
import { PersonaGlyph, personaGlyphs, personaSwatches, personaTiles } from "@/lib/act-as-icons";
import { cn } from "@/lib/utils";
import {
  PERSONA_COLORS,
  PERSONA_ICON_KEYS,
  type PersonaColor,
} from "../../../src/shared/act-as-icons.ts";
import { HugeiconsIcon } from "@hugeicons/react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type Persona = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  icon: string | null;
  color: PersonaColor;
  routineIds: string[];
  updatedAt: string;
  threadId?: string | null;
};

const IDEAS = [
  { title: "Fantasy manager", prompt: "/actas my fantasy football manager", icon: "hi:football", color: "green" },
  { title: "Inbox triage", prompt: "/actas an inbox triager that sorts my email each morning", icon: "hi:mail", color: "blue" },
  { title: "Trip planner", prompt: "/actas a trip planner for weekend getaways", icon: "hi:travel", color: "violet" },
] as const;

export const commandFor = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const compose = (text: string) => window.dispatchEvent(new CustomEvent("tot-compose", { detail: text }));

/** An uploaded picture, or its Hugeicons icon on a colored tile. */
export function PersonaIcon({
  persona,
  className,
}: {
  persona: Pick<Persona, "id" | "icon" | "updatedAt"> & { color?: PersonaColor };
  className?: string;
}) {
  const photo = persona.icon?.startsWith("file:");
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl [&_svg]:size-[55%]",
        !photo && personaTiles[persona.color ?? "slate"],
        className,
      )}
    >
      {photo ? (
        <img
          src={`/api/act-as/picture?id=${encodeURIComponent(persona.id)}&v=${encodeURIComponent(persona.updatedAt)}`}
          alt=""
          className="size-full object-cover"
        />
      ) : (
        <PersonaGlyph name={persona.icon} />
      )}
    </span>
  );
}

type Draft = {
  previousId: string | null;
  id: string;
  name: string;
  description: string;
  icon: string | null;
  color: PersonaColor;
  instructions: string;
  picture: File | null;
};
const blank: Draft = {
  previousId: null,
  id: "",
  name: "",
  description: "",
  icon: "hi:acting",
  color: "violet",
  instructions: "",
  picture: null,
};
const STARTER = `## Role
What this persona is for, in one or two sentences.

## What it does
- What it checks, and how often
- Which sites or accounts it uses

## Before acting
What it may do on its own, and what it must ask you first.

## How it reports
How it answers you: short summary, proposals to confirm, results.

## Never
What it must never do.
`;

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-foreground/80">{label}</span>
      {children}
      {hint && <span className="text-[0.7rem] leading-snug text-muted-foreground">{hint}</span>}
    </div>
  );
}

const PICKER_COLUMNS = 8;
function IconPicker({ draft, set }: { draft: Draft; set: (patch: Partial<Draft>) => void }) {
  const [query, setQuery] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const keys = useMemo(() => PERSONA_ICON_KEYS.filter((key) => key.includes(query.trim().toLowerCase())), [query]);
  const hasPhoto = Boolean(draft.picture) || (draft.icon?.startsWith("file:") ?? false);
  return (
    <div className="flex w-[19.75rem] flex-col gap-3">
      <div className="flex items-center justify-between">
        {PERSONA_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`${color} tile`}
            aria-pressed={draft.color === color}
            onClick={() => set({ color })}
            className={cn(
              "size-5 rounded-full ring-offset-2 ring-offset-popover transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-ring",
              personaSwatches[color],
              draft.color === color ? "ring-2 ring-foreground/70" : "hover:ring-2 hover:ring-foreground/25",
            )}
          />
        ))}
      </div>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search icons"
          aria-label="Search icons"
          className="h-8 w-full rounded-lg border border-input bg-transparent pr-2.5 pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        />
      </div>
      {/* Every icon fits without scrolling: eight 2.25rem columns, 0.25rem gaps. */}
      <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${PICKER_COLUMNS}, 2.25rem)` }}>
        {keys.map((key) => {
          const chosen = !hasPhoto && draft.icon === `hi:${key}`;
          return (
            <button
              key={key}
              type="button"
              title={key}
              aria-label={key}
              aria-pressed={chosen}
              onClick={() => set({ icon: `hi:${key}`, picture: null })}
              className={cn(
                "flex size-9 items-center justify-center rounded-lg text-foreground/75 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[1.125rem]",
                chosen ? personaTiles[draft.color] : "hover:bg-accent hover:text-foreground",
              )}
            >
              <HugeiconsIcon icon={personaGlyphs[key]} strokeWidth={1.75} />
            </button>
          );
        })}
        {!keys.length && <p className="col-span-full py-6 text-center text-xs text-muted-foreground">No icons match.</p>}
      </div>
      <div className="flex items-center gap-1 border-t border-border/70 pt-2.5">
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0];
            if (picked) set({ picture: picked });
            event.target.value = "";
          }}
        />
        <Button size="xs" variant="ghost" onClick={() => file.current?.click()}>
          <ImageIcon data-icon="inline-start" /> {hasPhoto ? "Change photo" : "Use a photo"}
        </Button>
        {hasPhoto && (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            onClick={() => set({ picture: null, icon: draft.icon && !draft.icon.startsWith("file:") ? draft.icon : "hi:acting" })}
          >
            Remove photo
          </Button>
        )}
      </div>
    </div>
  );
}

function Editor({ initial, persona, onDone }: { initial: Draft; persona: Persona | null; onDone: (saved: boolean) => void }) {
  const [draft, setDraft] = useState(initial);
  const [commandEdited, setCommandEdited] = useState(Boolean(initial.previousId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useMemo(() => (draft.picture ? URL.createObjectURL(draft.picture) : null), [draft.picture]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const saved = await post<Persona>("/api/act-as", {
        action: "save",
        previousId: draft.previousId ?? undefined,
        id: draft.id,
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
        icon: draft.icon ?? "",
        color: draft.color,
      });
      if (draft.picture) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("The picture could not be read."));
          reader.readAsDataURL(draft.picture!);
        });
        await post("/api/act-as/picture", { id: saved.id, dataUrl });
      }
      onDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The persona could not be saved.");
      setBusy(false);
    }
  }

  const ready = draft.name.trim() && draft.id && draft.instructions.trim();
  const tile = preview ? (
    <img src={preview} alt="" className="size-full object-cover" />
  ) : (
    <PersonaIcon
      persona={{ id: draft.previousId ?? "new", icon: draft.icon, color: draft.color, updatedAt: persona?.updatedAt ?? "" }}
      className="size-full rounded-none"
    />
  );
  return (
    <div className="flex flex-col rounded-2xl border border-border bg-card shadow-xs">
      <div className="flex flex-col gap-5 p-5">
        <div className="flex items-start gap-4">
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="Choose icon"
                className="group/tile relative size-[4.5rem] shrink-0 overflow-hidden rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {tile}
                <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-center text-[0.65rem] font-medium text-white opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100">
                  Change
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-3">
              <IconPicker draft={draft} set={set} />
            </PopoverContent>
          </Popover>
          <div className="grid min-w-0 flex-1 items-start gap-4 sm:grid-cols-2">
            <Field label="Name">
              <Input
                value={draft.name}
                placeholder="Fantasy Manager"
                onChange={(event) =>
                  set({ name: event.target.value, ...(commandEdited ? {} : { id: commandFor(event.target.value) }) })
                }
                className="h-9"
              />
            </Field>
            <Field label="Command" hint="Type it in chat to call it.">
              <div className="flex h-9 items-center rounded-md border border-input bg-transparent pl-3 text-sm transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
                <span className="text-muted-foreground">/</span>
                <input
                  value={draft.id}
                  placeholder="fantasy-manager"
                  aria-label="Command"
                  onChange={(event) => {
                    setCommandEdited(true);
                    set({ id: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40) });
                  }}
                  className="h-full min-w-0 flex-1 bg-transparent pr-3 outline-none"
                />
              </div>
            </Field>
          </div>
        </div>

        <Field label="Description" hint="What it does and when to call it. Shown in suggestions.">
          <Input
            value={draft.description}
            placeholder="Checks my lineup, watches the waiver wire and suggests trades"
            maxLength={300}
            onChange={(event) => set({ description: event.target.value })}
            className="h-9"
          />
        </Field>

        <Field label="Instructions" hint="The persona's skill in Markdown: its role, what it checks, what needs your OK, how it reports.">
          <div className="relative">
            <Textarea
              value={draft.instructions}
              placeholder="How this persona works…"
              onChange={(event) => set({ instructions: event.target.value })}
              className="min-h-60 font-mono text-xs leading-relaxed"
            />
            {!draft.instructions && (
              <Button size="xs" variant="outline" className="absolute right-2 bottom-2" onClick={() => set({ instructions: STARTER })}>
                Start from an outline
              </Button>
            )}
          </div>
        </Field>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 rounded-b-2xl border-t border-border/70 bg-muted/30 px-5 py-3">
        <p className="min-w-0 truncate text-xs text-muted-foreground">Saved as SKILL.md in Tot's own folder.</p>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDone(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={busy || !ready} onClick={() => void save()}>
            {busy && <Spinner data-icon="inline-start" />}
            {persona ? "Save changes" : "Create persona"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function PersonaRow({ persona, onEdit, onChange }: { persona: Persona; onEdit: () => void; onChange: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <li className="group/persona flex flex-col gap-3 rounded-2xl border border-border/70 bg-card p-4 transition-colors hover:border-border">
      <div className="flex items-start gap-3.5">
        <PersonaIcon persona={persona} className="size-11" />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-semibold">{persona.name}</span>
            <code className="rounded-md bg-muted px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">/{persona.id}</code>
          </p>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
            {persona.description || "No description yet."}
          </p>
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-[0.7rem] text-muted-foreground">
            <span>{persona.threadId ? "Thread running" : "Not started yet"}</span>
            {persona.routineIds.length > 0 && (
              <span>
                {persona.routineIds.length} routine{persona.routineIds.length === 1 ? "" : "s"}
              </span>
            )}
          </p>
        </div>
        {!confirming && (
          <span className="flex shrink-0 items-center gap-0.5">
            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${persona.name}`} title="Edit" onClick={onEdit}>
              <PenLineIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive"
              aria-label={`Delete ${persona.name}`}
              title="Delete"
              onClick={() => setConfirming(true)}
            >
              <Trash2Icon />
            </Button>
          </span>
        )}
      </div>
      {confirming ? (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-destructive/5 px-3 py-2 text-xs">
          <span>Delete {persona.name}? Its routines and past work stay.</span>
          <span className="flex shrink-0 gap-1">
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
              Keep
            </Button>
            <Button
              size="xs"
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await post("/api/act-as", { action: "delete", id: persona.id });
                  await onChange();
                } catch (cause) {
                  setError(cause instanceof Error ? cause.message : "The persona could not be deleted.");
                  setBusy(false);
                }
              }}
            >
              Delete
            </Button>
          </span>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button size="xs" variant="outline" onClick={() => compose(`/${persona.id} `)}>
            <MessageCircleIcon data-icon="inline-start" /> Use in chat
          </Button>
          <Button size="xs" variant="ghost" onClick={() => compose(`Change my /${persona.id} persona so it `)}>
            Edit with Tot
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

export function ActAsSettings() {
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ draft: Draft; persona: Persona | null } | null>(null);
  const load = useCallback(async () => {
    try {
      setPersonas((await getJson<{ personas: Persona[] }>("/api/act-as")).personas);
      void refreshPersonas();
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Act As personas could not be loaded.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-7 items-center justify-between gap-4 px-1">
        <h3 className="flex min-w-0 items-center gap-2 text-sm text-foreground/70 [&_svg]:size-4 [&_svg]:shrink-0">
          <MaskTheaterIcon />
          <span className="truncate">Act As</span>
        </h3>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => compose("/actas ")}>
            <MessageCircleIcon data-icon="inline-start" />
            Create with Tot
          </Button>
          <Button size="sm" variant="outline" disabled={Boolean(editing)} onClick={() => setEditing({ draft: blank, persona: null })}>
            <PlusIcon data-icon="inline-start" />
            New
          </Button>
        </div>
      </div>
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        Personas are bots inside Tot, each with one job. Call one with its <code>/command</code> or by name, and Tot runs it in its
        own private thread and relays what it says. Only Tot uses them.
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {editing && (
        <Editor
          key={editing.persona?.id ?? "new"}
          initial={editing.draft}
          persona={editing.persona}
          onDone={(saved) => {
            setEditing(null);
            if (saved) void load();
          }}
        />
      )}
      {personas === null ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      ) : personas.length ? (
        <ul className="flex flex-col gap-2">
          {personas.map((persona) =>
            editing?.persona?.id === persona.id ? null : (
              <PersonaRow
                key={persona.id}
                persona={persona}
                onChange={load}
                onEdit={() =>
                  setEditing({
                    persona,
                    draft: {
                      previousId: persona.id,
                      id: persona.id,
                      name: persona.name,
                      description: persona.description,
                      icon: persona.icon ?? "hi:acting",
                      color: persona.color,
                      instructions: persona.instructions,
                      picture: null,
                    },
                  })
                }
              />
            ),
          )}
        </ul>
      ) : (
        !editing && (
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border px-4 py-8 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-violet-500/15 text-violet-600 dark:text-violet-400">
              <MaskTheaterIcon className="size-6" />
            </span>
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">Make your first persona</p>
              <p className="text-xs text-muted-foreground">Type /actas in chat and Tot walks you through it, or start from one of these.</p>
            </div>
            <div className="grid w-full gap-2 sm:grid-cols-3">
              {IDEAS.map((idea) => (
                <button
                  key={idea.title}
                  type="button"
                  onClick={() => compose(idea.prompt)}
                  className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-card px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent"
                >
                  <PersonaIcon persona={{ id: idea.title, icon: idea.icon, color: idea.color, updatedAt: "" }} className="size-8 rounded-lg" />
                  <span className="font-medium">{idea.title}</span>
                </button>
              ))}
            </div>
          </div>
        )
      )}
    </div>
  );
}
