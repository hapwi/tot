import { useEffect, useRef, useState, type RefObject } from "react";
import {
  ArchiveIcon,
  ImageIcon,
  ListChecksIcon,
  PaperclipIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { createPromptStashSync } from "@/lib/chat/stash-sync";
import { taskMessage } from "@/lib/task-context";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type StashedPrompt = {
  id: string;
  createdAt: string;
  prompt: string;
  attachments: unknown[];
  files?: unknown[];
  droppedImageNames: string[];
  pendingImageCount?: number;
  [key: string]: unknown;
};
const decode = (values: unknown[]): StashedPrompt[] =>
  values.filter((item): item is StashedPrompt =>
    Boolean(
      item &&
      typeof item === "object" &&
      "id" in item &&
      typeof item.id === "string" &&
      "createdAt" in item &&
      typeof item.createdAt === "string" &&
      "prompt" in item &&
      typeof item.prompt === "string" &&
      "attachments" in item &&
      Array.isArray(item.attachments),
    ),
  );

const formatSaved = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
};

export function PromptStash({
  canSave,
  onSave,
  onSaved,
  saveRef,
  onRestore,
  onError,
}: {
  canSave: boolean;
  onSave: () => Promise<Omit<StashedPrompt, "id" | "createdAt">>;
  onSaved: (entry: StashedPrompt) => void;
  saveRef: RefObject<(() => Promise<void>) | null>;
  onRestore: (entry: StashedPrompt) => void;
  onError: (message: string) => void;
}) {
  const key = machineStorageKey("t3code:prompt-stash:v2");
  const [entries, setEntries] = useState<StashedPrompt[]>(() => {
    try {
      return decode(JSON.parse(localStorage.getItem(key) ?? "null")?.state?.entries ?? []);
    } catch {
      return [];
    }
  });
  const current = useRef(entries);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [open, setOpen] = useState(false);
  const replace = (next: StashedPrompt[]) => {
    localStorage.setItem(key, JSON.stringify({ state: { entries: next }, version: 2 }));
    current.current = next;
    setEntries(next);
  };
  const [sync] = useState(() =>
    createPromptStashSync({
      endpoint: "/api/prompt-stash",
      maxEntries: 20,
      storageKey: `${key}:sync`,
      storage: localStorage,
      request: apiFetch,
      getEntries: () => current.current,
      replaceEntries: replace,
      decodeEntries: decode,
    }),
  );
  useEffect(() => sync.start(), [sync]);
  const remove = (id: string) => {
    replace(current.current.filter((entry) => entry.id !== id));
    sync.remove(id);
  };
  const save = useStableCallback(async () => {
    if (saving.current || !canSave) return;
    saving.current = true;
    setBusy(true);
    try {
      const value = await onSave();
      const entry = {
        ...value,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      } as StashedPrompt;
      replace([entry, ...current.current].slice(0, 20));
      sync.put(entry.id);
      onSaved(entry);
    } catch (error) {
      onError(error instanceof Error ? error.message : "The prompt could not be saved.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  });
  useEffect(() => {
    saveRef.current = save;
    return () => {
      saveRef.current = null;
    };
  }, [save, saveRef]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="relative size-7 rounded-full text-muted-foreground"
          aria-label={`Saved prompts${entries.length ? ` (${entries.length})` : ""}`}
          title="Saved prompts (Ctrl+S / ⌘S to stash)"
        >
          <ArchiveIcon className="size-4" />
          {entries.length > 0 && (
            <span
              aria-hidden
              className="pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums ring-2 ring-background"
            >
              {entries.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="w-[min(22rem,calc(100vw-1.5rem))] gap-0 p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
          <div className="min-w-0">
            <p className="font-medium">Saved prompts</p>
            <p className="text-xs text-muted-foreground">
              {entries.length ? `${entries.length} of 20 · synced across devices` : "Up to 20"}
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!canSave || busy}
            title="Save current draft (Ctrl+S / ⌘S)"
            onClick={() => void save()}
          >
            <PlusIcon />
            {busy ? "Saving…" : "Save draft"}
          </Button>
        </div>
        {entries.length ? (
          <ul className="max-h-[min(20rem,50dvh)] overflow-y-auto overscroll-contain p-1">
            {entries.map((entry) => {
              const { text, reference } = taskMessage(entry.prompt);
              const images = entry.attachments.length + (entry.pendingImageCount ?? 0);
              const files = entry.files?.length ?? 0;
              const context = Array.isArray(entry.records) ? entry.records.length : 0;
              return (
                <li key={entry.id} className="group/row flex items-stretch gap-0.5">
                  <button
                    type="button"
                    className="flex min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
                    aria-label={`Restore saved prompt: ${text || "Saved attachments"}`}
                    disabled={!canSave && busy}
                    onClick={() => {
                      try {
                        onRestore(entry);
                        setOpen(false);
                      } catch (error) {
                        onError(
                          error instanceof Error
                            ? error.message
                            : "The prompt could not be restored.",
                        );
                      }
                    }}
                  >
                    <span
                      className={cn(
                        "line-clamp-2 text-sm leading-snug break-words",
                        !text && "text-muted-foreground italic",
                      )}
                    >
                      {text || "Attachments only"}
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span className="tabular-nums">{formatSaved(entry.createdAt)}</span>
                      {reference && (
                        <span className="flex min-w-0 max-w-full items-center gap-1">
                          <ListChecksIcon className="size-3 shrink-0" />
                          <span className="truncate">{reference.title}</span>
                        </span>
                      )}
                      {images > 0 && (
                        <span className="flex items-center gap-1">
                          <ImageIcon className="size-3" />
                          {images}
                        </span>
                      )}
                      {files > 0 && (
                        <span className="flex items-center gap-1">
                          <PaperclipIcon className="size-3" />
                          {files}
                        </span>
                      )}
                      {context > 0 && <span>{context} context</span>}
                    </span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="my-auto size-8 text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:size-7"
                    aria-label="Delete saved prompt"
                    title="Delete saved prompt"
                    onClick={() => remove(entry.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-1 px-4 py-6 text-center">
            <span className="mb-1 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <ArchiveIcon className="size-4" />
            </span>
            <p className="text-sm font-medium">Nothing saved yet</p>
            <p className="max-w-60 text-xs text-muted-foreground">
              Save a draft to pick it up later, on any of your Tot devices.
            </p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
