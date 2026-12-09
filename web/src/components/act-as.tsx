import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PersonaGlyph } from "@/components/persona-glyph";
import { ProjectFavicon } from "@/components/agent-task";
import { useKnownProjects } from "@/state/selectors";
// Act As personas: Tot-only skills invoked with /<command>. Chat can create and edit them; so can this page.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ImageIcon,
  MaskTheaterIcon,
  MessageCircleIcon,
  PenLineIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "@/components/icons";
import { post } from "@/lib/api";
import { refreshPersonas, usePersonaSettings, type PersonaSummary } from "@/lib/act-as";
import { personaGlyphs, personaSwatches, personaTiles } from "@/lib/act-as-icons";
import { cn } from "@/lib/utils";
import { personaStatus } from "@/lib/persona-presentation";
import type { AppReference } from "../../../src/shared/app-references.ts";
import { AppMentionChips } from "./chat/app-mentions";
import {
  PERSONA_COLORS,
  PERSONA_ICON_KEYS,
  type PersonaColor,
} from "../../../src/shared/act-as-icons.ts";
import { HugeiconsIcon } from "@hugeicons/react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SettingsEmpty, SettingsSectionHeader } from "@/components/settings-layout";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type Persona = {
  id: string;
  name: string;
  description: string;
  capabilities?: string[];
  instructions: string;
  projectBot?: true;
  projectId?: string;
  icon: string | null;
  color: PersonaColor;
  routineIds: string[];
  updatedAt: string;
  threadId?: string | null;
  apps?: AppReference[];
};

const IDEAS = [
  {
    title: "Fantasy manager",
    prompt: "/actas my fantasy football manager",
    icon: "hi:football",
    color: "green",
  },
  {
    title: "Inbox triage",
    prompt: "/actas an inbox triager that sorts my email each morning",
    icon: "hi:mail",
    color: "blue",
  },
  {
    title: "Trip planner",
    prompt: "/actas a trip planner for weekend getaways",
    icon: "hi:travel",
    color: "violet",
  },
] as const;

const commandFor = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const compose = (text: string) =>
  window.dispatchEvent(new CustomEvent("tot-compose", { detail: text }));

/** A project's favicon, an uploaded picture, or a persona glyph. */
export function PersonaIcon({
  persona,
  className,
}: {
  persona: Pick<Persona, "id" | "icon" | "updatedAt" | "projectBot" | "projectId"> & {
    color?: PersonaColor;
  };
  className?: string;
}) {
  if (persona.projectBot || persona.id.startsWith("project:")) {
    return (
      <ProjectBotIcon
        projectId={persona.projectBot ? persona.projectId : persona.id.slice("project:".length)}
        className={className}
      />
    );
  }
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

function ProjectBotIcon({ projectId, className }: { projectId?: string; className?: string }) {
  const project = useKnownProjects().find((item) => item.id === projectId);
  return <ProjectFavicon project={project} className={cn("size-10", className)} />;
}

type Draft = {
  previousId: string | null;
  id: string;
  name: string;
  description: string;
  capabilities: string;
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
  capabilities: "",
  icon: "hi:acting",
  color: "violet",
  instructions: "",
  picture: null,
};
const STARTER = `## Role
The specialist's job and the result it is responsible for.

## Context and tools
What it needs to know and which connected apps or tools it should use.

## How it works
The steps it follows and how it checks the result.

## Boundaries
What it may do independently and what needs your approval.

## How it reports
The useful result, supporting evidence and any open work.
`;

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-foreground/80">{label}</span>
      {children}
      {hint && <span className="text-ui-2xs leading-snug text-muted-foreground">{hint}</span>}
    </div>
  );
}

const PICKER_COLUMNS = 8;
function IconPicker({ draft, set }: { draft: Draft; set: (patch: Partial<Draft>) => void }) {
  const [query, setQuery] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const keys = useMemo(
    () => PERSONA_ICON_KEYS.filter((key) => key.includes(query.trim().toLowerCase())),
    [query],
  );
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
              draft.color === color
                ? "ring-2 ring-foreground/70"
                : "hover:ring-2 hover:ring-foreground/25",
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
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${PICKER_COLUMNS}, 2.25rem)` }}
      >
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
        {!keys.length && (
          <p className="col-span-full py-6 text-center text-xs text-muted-foreground">
            No icons match.
          </p>
        )}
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
            onClick={() =>
              set({
                picture: null,
                icon: draft.icon && !draft.icon.startsWith("file:") ? draft.icon : "hi:acting",
              })
            }
          >
            Remove photo
          </Button>
        )}
      </div>
    </div>
  );
}

function Editor({
  initial,
  persona,
  onDone,
}: {
  initial: Draft;
  persona: Persona | null;
  onDone: (saved: boolean) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const commandEdited = useRef(Boolean(initial.previousId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!draft.picture) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(draft.picture);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [draft.picture]);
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
        capabilities: draft.capabilities
          .split(",")
          .map((label) => label.trim())
          .filter(Boolean),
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

  const changed = (Object.keys(initial) as (keyof Draft)[]).some(
    (key) => draft[key] !== initial[key],
  );
  const ready = deriveEditorReady(draft);
  const tile = preview ? (
    <img src={preview} alt="" className="size-full object-cover" />
  ) : (
    <PersonaIcon
      persona={{
        id: draft.previousId ?? "new",
        icon: draft.icon,
        color: draft.color,
        updatedAt: persona?.updatedAt ?? "",
      }}
      className="size-full rounded-none"
    />
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onDone(false);
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-[min(38rem,calc(var(--tot-viewport-height,100dvh)-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-5 pb-3">
          <DialogTitle className="truncate text-base">
            {persona ? `Edit ${persona.name}` : "New persona"}
          </DialogTitle>
          {changed && (
            <span className="shrink-0 text-xs text-muted-foreground">Unsaved changes</span>
          )}
        </div>
        <Tabs defaultValue="profile" className="min-h-0 flex-1 gap-0">
          <TabsList className="mx-5 mb-2 shrink-0">
            <TabsTrigger value="profile">Profile</TabsTrigger>
            <TabsTrigger value="instructions">Instructions</TabsTrigger>
          </TabsList>
          <TabsContent value="profile" className="min-h-0 space-y-5 overflow-y-auto px-5 pt-2 pb-4">
            <div className="flex items-start gap-4">
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label="Choose icon"
                    className="group/tile relative size-12 shrink-0 overflow-hidden rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                      set({
                        name: event.target.value,
                        ...(commandEdited.current ? {} : { id: commandFor(event.target.value) }),
                      })
                    }
                    className="h-9"
                    aria-label="Persona name"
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
                        commandEdited.current = true;
                        set({
                          id: event.target.value
                            .toLowerCase()
                            .replace(/[^a-z0-9-]/g, "-")
                            .slice(0, 40),
                        });
                      }}
                      className="h-full min-w-0 flex-1 bg-transparent pr-3 outline-none"
                    />
                  </div>
                </Field>
              </div>
            </div>

            <Field
              label="Description"
              hint="What it does and when to call it. Shown in suggestions."
            >
              <Textarea
                value={draft.description}
                rows={2}
                placeholder="Checks my lineup, watches the waiver wire and suggests trades"
                aria-label="Persona description"
                maxLength={300}
                onChange={(event) => set({ description: event.target.value.replace(/\n/g, " ") })}
                className="max-h-40 min-h-16 resize-none text-sm leading-relaxed text-pretty"
              />
            </Field>
            <Field label="Routing expertise">
              <Input
                value={draft.capabilities}
                placeholder="Accessibility, design systems"
                aria-label="Routing expertise"
                maxLength={500}
                onChange={(event) => set({ capabilities: event.target.value })}
              />
            </Field>
          </TabsContent>
          <TabsContent
            value="instructions"
            className="relative mx-5 mb-4 flex min-h-0 flex-1 flex-col"
          >
            <Textarea
              value={draft.instructions}
              placeholder="How this persona works…"
              aria-label="Persona instructions"
              onChange={(event) => set({ instructions: event.target.value })}
              className="min-h-40 flex-1 resize-none overflow-y-auto [field-sizing:fixed] p-3 text-sm leading-relaxed"
            />
            {!draft.instructions && (
              <Button
                size="xs"
                variant="outline"
                className="absolute right-2 bottom-2"
                onClick={() => set({ instructions: STARTER })}
              >
                Start from an outline
              </Button>
            )}
          </TabsContent>
        </Tabs>

        <div className="flex shrink-0 items-center justify-between gap-3 rounded-b-2xl border-t border-border/70 bg-muted/30 px-5 py-3">
          {error ? (
            <p role="alert" className="min-w-0 text-xs text-destructive [overflow-wrap:anywhere]">
              {error}
            </p>
          ) : (
            <p className="min-w-0 truncate text-xs text-muted-foreground max-sm:hidden">
              Changes apply to the persona’s next request.
            </p>
          )}
          <div className="ml-auto flex shrink-0 gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDone(false)}>
              Cancel
            </Button>
            <EditorButton sectionState={{ busy, ready, persona, changed, save }} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PersonaRow({
  persona,
  onEdit,
  onChange,
}: {
  persona: PersonaSummary;
  onEdit: () => void;
  onChange: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = personaStatus(persona);
  return (
    <li
      data-persona-state={status.state}
      className="group/persona flex flex-col gap-2.5 px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <PersonaIcon persona={persona} className="size-9" />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm leading-snug font-medium [overflow-wrap:anywhere]">
              {persona.name}
            </span>
            <code className="text-xs text-muted-foreground">/{persona.id}</code>
          </p>
          <p
            className="mt-1 line-clamp-3 max-w-[68ch] text-xs leading-relaxed text-pretty text-muted-foreground [overflow-wrap:anywhere]"
            title={persona.description || undefined}
          >
            {persona.description || "No description yet."}
          </p>
          {persona.apps?.length ? (
            <div className="mt-2">
              <AppMentionChips apps={persona.apps} />
            </div>
          ) : null}
          <p className="mt-1 flex flex-wrap gap-x-3 empty:hidden text-ui-2xs text-muted-foreground">
            {status.state !== "ready" && (
              <span
                role="status"
                className={cn(
                  "inline-flex items-center gap-2",
                  status.state === "attention" && "text-(--tot-waiting)",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    status.state === "attention"
                      ? "bg-(--tot-waiting)"
                      : status.state === "working"
                        ? "bg-foreground/60"
                        : "bg-muted-foreground/40",
                  )}
                />
                {status.label}
              </span>
            )}
            {status.detail && <span>{status.detail}</span>}
            {persona.routineIds.length > 0 && (
              <span>
                {persona.routineIds.length} routine{persona.routineIds.length === 1 ? "" : "s"}
              </span>
            )}
          </p>
        </div>
        {!confirming && (
          <span className="flex shrink-0 items-center gap-0.5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Edit ${persona.name}`}
              title="Edit"
              onClick={onEdit}
            >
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
                  setError(
                    cause instanceof Error ? cause.message : "The persona could not be deleted.",
                  );
                  setBusy(false);
                }
              }}
            >
              Delete
            </Button>
          </span>
        </div>
      ) : (
        <div className="ml-12 flex flex-wrap gap-1.5">
          <Button size="xs" variant="secondary" onClick={() => compose(`/${persona.id} `)}>
            <MessageCircleIcon data-icon="inline-start" /> Chat with persona
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => compose(`Change my /${persona.id} persona so it `)}
          >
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
  const { items, loaded, loading, error } = usePersonaSettings();
  const personas = items.filter((item) => !item.projectBot);
  const [editing, setEditing] = useState<{ draft: Draft; persona: Persona | null } | null>(null);
  const load = refreshPersonas;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SettingsSectionHeader
        title="Your personas"
        action={
          <>
            <Button size="sm" variant="ghost" onClick={() => compose("/actas ")}>
              <MessageCircleIcon data-icon="inline-start" />
              Create with Tot
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(editing)}
              onClick={() => setEditing({ draft: blank, persona: null })}
            >
              <PlusIcon data-icon="inline-start" />
              New persona
            </Button>
          </>
        }
      />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>
            {error}
            <Button size="sm" variant="outline" disabled={loading} onClick={() => void load()}>
              Retry
            </Button>
          </AlertDescription>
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
      {!loaded ? (
        !error && (
          <div role="status" aria-label="Loading personas" className="flex flex-col gap-2">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
        )
      ) : personas.length ? (
        <ul className="tot-settings-card divide-y divide-border/60 overflow-hidden rounded-xl bg-card">
          {personas.map((persona) => (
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
                    capabilities: persona.capabilities?.join(", ") ?? "",
                    icon: persona.icon ?? "hi:acting",
                    color: persona.color,
                    instructions: persona.instructions,
                    picture: null,
                  },
                })
              }
            />
          ))}
        </ul>
      ) : (
        !editing && (
          <SettingsEmpty
            icon={<MaskTheaterIcon />}
            title="No personas yet"
            description="Give Tot a role to create, or choose an idea below."
          >
            <div className="grid w-full gap-2 sm:grid-cols-3">
              {IDEAS.map((idea) => (
                <button
                  key={idea.title}
                  type="button"
                  onClick={() => compose(idea.prompt)}
                  className="tot-card tot-card-interactive focus-ring flex items-center gap-2.5 px-3 py-2.5 text-left text-sm hover:bg-accent"
                >
                  <PersonaIcon
                    persona={{ id: idea.title, icon: idea.icon, color: idea.color, updatedAt: "" }}
                    className="size-8 rounded-lg"
                  />
                  <span className="font-medium">{idea.title}</span>
                </button>
              ))}
            </div>
          </SettingsEmpty>
        )
      )}
    </div>
  );
}

function deriveEditorReady(draft: Draft): string {
  return draft.name.trim() && draft.id && draft.instructions.trim();
}

function EditorButton({
  sectionState,
}: {
  sectionState: {
    busy: boolean;
    ready: ReturnType<typeof deriveEditorReady>;
    persona: Parameters<typeof Editor>[0]["persona"];
    changed: boolean;
    save: () => Promise<void>;
  };
}) {
  const { busy, ready, persona, changed, save } = sectionState;
  return (
    <Button
      size="sm"
      disabled={busy || !ready || Boolean(persona && !changed)}
      onClick={() => void save()}
    >
      {busy && <Spinner data-icon="inline-start" />}
      {persona ? "Save changes" : "Create persona"}
    </Button>
  );
}
