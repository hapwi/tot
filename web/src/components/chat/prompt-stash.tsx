import { useEffect, useRef, useState, type RefObject } from "react";
import { ArchiveIcon, XIcon } from "lucide-react";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { createPromptStashSync } from "@/lib/chat/stash-sync";
import { taskMessage } from "@/lib/task-context";
import { useStableCallback } from "@/hooks/use-stable-callback";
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
          className="size-7 rounded-md text-muted-foreground"
          aria-label={`Saved prompts${entries.length ? ` (${entries.length})` : ""}`}
          title="Saved prompts (Ctrl+S / ⌘S to stash)"
        >
          <ArchiveIcon className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canSave || busy}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save current draft"}
        </Button>
        <div className="max-h-72 space-y-1 overflow-auto">
          {!entries.length && (
            <p className="py-2 text-xs text-muted-foreground">
              Saved prompts are shared across your Tot devices.
            </p>
          )}
          {entries.map((entry) => (
            <div key={entry.id} className="flex gap-1">
              <button
                type="button"
                className="min-w-0 flex-1 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
                disabled={!canSave && busy}
                onClick={() => {
                  try {
                    onRestore(entry);
                    setOpen(false);
                  } catch (error) {
                    onError(
                      error instanceof Error ? error.message : "The prompt could not be restored.",
                    );
                  }
                }}
              >
                <span className="line-clamp-2">
                  {taskMessage(entry.prompt).text || "Saved attachments"}
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(entry.createdAt).toLocaleDateString()}
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Delete saved prompt"
                onClick={() => remove(entry.id)}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
