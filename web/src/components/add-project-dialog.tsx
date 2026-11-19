import { shortPath } from "@/lib/project-path";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ArrowUpIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  FolderIcon,
  ServerIcon,
} from "@/components/icons";
import { post } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

type Listing = {
  path: string;
  parent: string | null;
  home: string;
  repository: boolean;
  machine: string;
  folders: { name: string; path: string; repository: boolean }[];
};

const basename = (path: string) => path.replace(/\/+$/, "").split("/").pop() ?? "";
/** `~/github/tot` reads better than the full home path. */

/**
 * Pick a project folder on the Tot host from any device, the way T3 Code does: the machine it
 * comes from, a folder browser that marks repositories, and a name taken from the folder.
 */
export function AddProjectDialog({
  compact = false,
  open,
  onOpenChange,
  onAdd,
}: {
  compact?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (input: { workspaceRoot: string; title: string }) => Promise<void>;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [typed, setTyped] = useState("");
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const browsing = useRef<AbortController | null>(null);
  async function browse(path: string) {
    browsing.current?.abort();
    const controller = new AbortController();
    browsing.current = controller;
    setLoading(true);
    setError("");
    try {
      const next = await post<Listing>("/api/projects/browse", { path }, controller.signal);
      if (controller.signal.aborted) return;
      setListing(next);
      setTyped(shortPath(next.path, next.home));
      setTitle(basename(next.path));
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "That folder can't be opened.");
    } finally {
      // This finally resets only the still-current request.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  const initialBrowse = useEffectEvent(() => {
    if (!listing) void browse("");
  });
  useEffect(() => {
    if (open) initialBrowse();
    return () => browsing.current?.abort();
  }, [open]);

  const resolveTyped = (value: string) =>
    listing && value.startsWith("~") ? `${listing.home}${value.slice(1)}` : value;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-phone-folder-picker={compact || undefined}
        className="flex flex-col gap-4 sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>Add a project</DialogTitle>
          <DialogDescription>
            Choose a folder on the computer where Tot runs.
            {!compact && " The code stays where it is."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
          <ServerIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">
            On <span className="font-medium">{listing?.machine ?? "the Tot host"}</span>
          </span>
          {!compact && (
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">Tot host</span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Up one folder"
            className="pointer-coarse:size-11"
            disabled={!listing?.parent || loading}
            onClick={() => listing?.parent && void browse(listing.parent)}
          >
            <ArrowUpIcon />
          </Button>
          <form
            className="min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              void browse(resolveTyped(typed.trim()));
            }}
          >
            <Input
              aria-label="Folder path"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              className="h-8 font-mono text-xs pointer-coarse:h-11"
              spellCheck={false}
            />
          </form>
        </div>

        <div className="h-64 min-h-24 shrink overflow-y-auto overscroll-contain rounded-lg border border-border">
          {loading && !listing ? (
            <div className="flex h-full items-center justify-center">
              <Spinner className="size-4" />
            </div>
          ) : listing?.folders.length ? (
            <ul className="divide-y divide-border/60">
              {listing.folders.map((folder) => (
                <li key={folder.path}>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void browse(folder.path)}
                    className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:bg-accent disabled:opacity-60"
                  >
                    {folder.repository ? (
                      <FolderGit2Icon aria-hidden className="size-4 shrink-0 text-primary" />
                    ) : (
                      <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                    {folder.repository && (
                      <span
                        className={
                          compact
                            ? "sr-only"
                            : "shrink-0 rounded bg-primary/10 px-1.5 text-[0.65rem] leading-4 font-medium text-primary"
                        }
                      >
                        Git
                      </span>
                    )}
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">No folders here.</p>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter className="items-end gap-3 sm:justify-between">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Name
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="h-8 text-sm text-foreground pointer-coarse:h-11"
            />
          </label>
          <Button
            type="button"
            disabled={!listing || adding || loading}
            onClick={async () => {
              if (!listing) return;
              setAdding(true);
              setError("");
              try {
                await onAdd({
                  workspaceRoot: listing.path,
                  title: title.trim() || basename(listing.path),
                });
                onOpenChange(false);
              } catch (cause) {
                setError(
                  cause instanceof Error ? cause.message : "Tot could not add this project.",
                );
              } finally {
                setAdding(false);
              }
            }}
            className={cn("pointer-coarse:min-h-11", listing?.repository && "shadow-xs")}
          >
            {adding && <Spinner data-icon="inline-start" />}
            Add {listing && !compact ? `“${basename(listing.path)}”` : "project"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
