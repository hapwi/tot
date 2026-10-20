import { useEffect, useState } from "react";

import type { DraftPhoto } from "@/components/composer-attachments";
import { apiFetch } from "@/lib/machines";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

// Rendering a multi-megabyte <pre> stalls the page; the attachment itself always carries everything.
const SHOWN_CHARS = 200_000;

type Loaded = { key: string; text?: string; error?: string };

/** Read-only view of a staged text attachment: the local file before upload, the stored upload after a reload. */
export function PastedTextViewer({
  item,
  onOpenChange,
}: {
  item: DraftPhoto | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = item ? `${item.id}:${item.photo?.id ?? ""}` : null;
  useEffect(() => {
    if (!item || !key) return;
    let stale = false;
    const read = item.file
      ? item.file.text()
      : item.photo
        ? apiFetch(item.photo.url).then((response) => {
            if (!response.ok) throw new Error("The attached text could not be read back.");
            return response.text();
          })
        : Promise.reject(new Error("This attachment has no readable content yet."));
    read.then(
      (text) => {
        if (!stale) setLoaded({ key, text });
      },
      (error: unknown) => {
        if (!stale)
          setLoaded({
            key,
            error: error instanceof Error ? error.message : "The attached text could not be read.",
          });
      },
    );
    return () => {
      stale = true;
    };
  }, [item, key]);
  const current = loaded?.key === key ? loaded : null;
  const text = current?.text;
  const lines = text === undefined ? 0 : text.split("\n").length;
  return (
    <Dialog open={Boolean(item)} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] max-w-[96vw] flex-col gap-3 sm:max-w-[min(96vw,56rem)]">
        <DialogHeader>
          <DialogTitle className="pr-6 break-words">{item?.name}</DialogTitle>
          <DialogDescription>
            {text === undefined
              ? "The full text is attached to this message."
              : `${text.length.toLocaleString()} characters, ${lines.toLocaleString()} ${lines === 1 ? "line" : "lines"}. The full text is attached to this message.`}
          </DialogDescription>
        </DialogHeader>
        {current?.error ? (
          <p role="alert" className="text-sm text-destructive">
            {current.error}
          </p>
        ) : text === undefined ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-3.5" />
            Reading the attachment…
          </p>
        ) : (
          <>
            <pre
              tabIndex={0}
              aria-label={`Contents of ${item?.name}`}
              className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {text.slice(0, SHOWN_CHARS)}
            </pre>
            {text.length > SHOWN_CHARS && (
              <p className="text-xs text-muted-foreground">
                Showing the first {SHOWN_CHARS.toLocaleString()} characters here. Nothing is cut
                from the attachment.
              </p>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
