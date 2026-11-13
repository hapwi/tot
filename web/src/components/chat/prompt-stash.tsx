import { useEffect, useRef, useState, type RefObject } from "react";
import {
  ArchiveIcon,
  ImageIcon,
  ListChecksIcon,
  PaperclipIcon,
  PlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "@/components/icons";
import { relativeTime } from "@/lib/api";
import { holdComposerPopup } from "@/lib/composer-overlay";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { createPromptStashSync } from "@/lib/chat/stash-sync";
import { taskMessage } from "@/lib/task-context";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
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

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A one-line preview; prompts without text are named by what they carry. */
const snippet = (text: string, images: number, files: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  if (line) return line;
  if (images && files) return plural(images + files, "attachment");
  if (images) return plural(images, "image");
  if (files) return plural(files, "file");
  return "Saved context";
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
  return (
    <PromptStashContent
      {...usePromptStashController({ canSave, onSave, onSaved, saveRef, onRestore, onError })}
    />
  );
}

function usePromptStashController({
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
  const list = useRef<HTMLUListElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // In the floating composer the popover opens only once its native view has room for it, and
  // keeps that room while open. Each open request has its own number, so an expansion that
  // finishes after a close, a second click or an unmount releases its hold instead of opening.
  const popup = useRef<{ release: () => void } | null>(null);
  const request = useRef(0);
  const releasePopup = () => {
    popup.current?.release();
    popup.current = null;
  };
  const changeOpen = (next: boolean) => {
    const id = ++request.current;
    if (!next || popup.current) {
      // Closing, or clicking the trigger again while the view is still expanding, cancels it.
      releasePopup();
      setOpen(false);
      setNotice(null);
      return;
    }
    const hold = holdComposerPopup();
    if (!hold) {
      setOpen(true);
      return;
    }
    popup.current = hold;
    const show = () => {
      if (request.current === id) setOpen(true);
      else hold.release();
    };
    hold.ready.then(show, () => {
      // Without confirmed room the popover still opens where it is, as it would outside the overlay.
      if (popup.current === hold) popup.current = null;
      hold.release();
      if (request.current === id) setOpen(true);
    });
  };
  useEffect(
    () => () => {
      request.current++;
      popup.current?.release();
      popup.current = null;
    },
    [],
  );
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘S" : "Ctrl+S";
  const rows = () => [
    ...(list.current?.querySelectorAll<HTMLButtonElement>("[data-stash-restore]") ?? []),
  ];
  const remove = (id: string) => {
    // Keyboard users keep their place: focus moves to the row that takes this one's spot.
    const buttons = rows();
    const index = buttons.findIndex((button) => button.dataset.stashRestore === id);
    const focused = buttons[index]?.parentElement?.contains(document.activeElement);
    replace(current.current.filter((entry) => entry.id !== id));
    sync.remove(id);
    if (!focused) return;
    requestAnimationFrame(() => {
      const next = rows();
      next[Math.min(index, next.length - 1)]?.focus();
    });
  };
  const restore = (entry: StashedPrompt) => {
    try {
      onRestore(entry);
      remove(entry.id);
      changeOpen(false);
    } catch (error) {
      // The composer refuses to overwrite an unsent draft; say so where the user is looking.
      setNotice(error instanceof Error ? error.message : "The prompt could not be restored.");
    }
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
      setNotice(null);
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
  const full = entries.length >= 20;

  return {
    busy,
    canSave,
    changeOpen,
    entries,
    full,
    list,
    notice,
    open,
    remove,
    restore,
    rows,
    save,
    shortcut,
  };
}

function PromptStashContent({
  busy,
  canSave,
  changeOpen,
  entries,
  full,
  list,
  notice,
  open,
  remove,
  restore,
  rows,
  save,
  shortcut,
}: ReturnType<typeof usePromptStashController>) {
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="relative size-7 rounded-full text-muted-foreground"
          aria-label={`Saved prompts${entries.length ? ` (${entries.length})` : ""}`}
          title={`Saved prompts (${shortcut} to save a draft)`}
        >
          <ArchiveIcon className="size-4" />
          {entries.length > 0 && (
            <span
              aria-hidden
              className="pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-ui-2xs leading-none font-semibold text-primary-foreground tabular-nums ring-2 ring-background"
            >
              {entries.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        aria-label="Saved prompts"
        className="w-[min(24rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(event) => {
          const first = rows()[0];
          if (!first) return;
          event.preventDefault();
          first.focus();
        }}
      >
        <div className="flex h-10 items-center gap-2 border-b border-border pr-1.5 pl-3">
          <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium">
            Saved prompts
            {entries.length > 0 && (
              <span
                className="text-xs font-normal text-muted-foreground tabular-nums"
                title={full ? "Saving another replaces the oldest" : undefined}
              >
                {full ? "20/20" : entries.length}
              </span>
            )}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            disabled={!canSave || busy}
            title={`Save current draft (${shortcut})`}
            onClick={() => void save()}
          >
            {busy ? <Spinner aria-hidden /> : <PlusIcon />}
            {busy ? "Saving…" : "Save draft"}
            <Kbd className="ml-1 max-sm:hidden">{shortcut}</Kbd>
          </Button>
        </div>
        {entries.length ? (
          <ul
            ref={list}
            aria-label="Saved prompts"
            className="flex max-h-[min(20rem,50dvh)] flex-col gap-px overflow-y-auto overscroll-contain p-1"
            onKeyDown={(event) => {
              const target = event.target;
              if (!(target instanceof HTMLButtonElement) || !target.dataset.stashRestore) return;
              const buttons = rows();
              const index = buttons.indexOf(target);
              const move = (next: number) => {
                event.preventDefault();
                buttons[(next + buttons.length) % buttons.length]?.focus();
              };
              if (event.key === "ArrowDown") move(index + 1);
              else if (event.key === "ArrowUp") move(index - 1);
              else if (event.key === "Home") move(0);
              else if (event.key === "End") move(buttons.length - 1);
              else if (
                event.key === "Delete" ||
                (event.key === "Backspace" && (event.metaKey || event.ctrlKey))
              ) {
                event.preventDefault();
                remove(target.dataset.stashRestore);
              }
            }}
          >
            {entries.map((entry) => {
              const { text, reference } = taskMessage(entry.prompt);
              const images = entry.attachments.length + (entry.pendingImageCount ?? 0);
              const files = entry.files?.length ?? 0;
              const context = Array.isArray(entry.records) ? entry.records.length : 0;
              const dropped = entry.droppedImageNames?.length ?? 0;
              const preview = snippet(text, images, files);
              return (
                <li
                  key={entry.id}
                  className="group/row flex items-center gap-1 rounded-md transition-colors hover:bg-accent has-[[data-stash-restore]:focus-visible]:bg-accent"
                >
                  <button
                    type="button"
                    data-stash-restore={entry.id}
                    className="flex min-w-0 flex-1 flex-col gap-1 rounded-md py-2 pl-2 text-left outline-none disabled:opacity-60"
                    aria-label={`Restore saved prompt: ${preview}`}
                    title={formatSaved(entry.createdAt)}
                    disabled={busy}
                    onClick={() => restore(entry)}
                  >
                    <span
                      className={cn(
                        "truncate text-sm leading-snug",
                        !text && "text-muted-foreground",
                      )}
                    >
                      {preview}
                    </span>
                    <span className="flex h-4 min-w-0 items-center gap-2.5 text-xs leading-4 text-muted-foreground">
                      <time dateTime={entry.createdAt} className="shrink-0 tabular-nums">
                        {relativeTime(entry.createdAt)}
                      </time>
                      {reference && (
                        <span className="flex min-w-0 items-center gap-1" title={reference.title}>
                          <ListChecksIcon className="size-3 shrink-0" aria-hidden />
                          <span className="truncate">{reference.title}</span>
                        </span>
                      )}
                      {entry.pendingImageCount ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <Spinner className="size-3" aria-hidden />
                          Saving {plural(entry.pendingImageCount, "image")}
                        </span>
                      ) : (
                        images > 0 && (
                          <span
                            className="flex shrink-0 items-center gap-1"
                            title={plural(images, "image")}
                          >
                            <ImageIcon className="size-3" aria-hidden />
                            {images}
                          </span>
                        )
                      )}
                      {files > 0 && (
                        <span
                          className="flex shrink-0 items-center gap-1"
                          title={plural(files, "file")}
                        >
                          <PaperclipIcon className="size-3" aria-hidden />
                          {files}
                        </span>
                      )}
                      {context > 0 && <span className="shrink-0">{context} context</span>}
                      {dropped > 0 && (
                        <span className="flex shrink-0 items-center gap-1 text-(--tot-waiting)">
                          <TriangleAlertIcon className="size-3" aria-hidden />
                          {plural(dropped, "image")} not saved
                        </span>
                      )}
                    </span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="mr-1 size-7 shrink-0 text-muted-foreground opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 pointer-coarse:opacity-100"
                    aria-label={`Delete saved prompt: ${preview}`}
                    title="Delete"
                    onClick={(event) => {
                      event.stopPropagation();
                      remove(entry.id);
                    }}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-4 py-8 text-center text-xs leading-relaxed text-muted-foreground">
            Nothing saved yet. Press <Kbd>{shortcut}</Kbd> to save your draft for later.
          </p>
        )}
        {notice && (
          <p role="alert" className="border-t border-border px-3 py-2 text-xs text-destructive">
            {notice}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
