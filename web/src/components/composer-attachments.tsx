import { FileTextIcon, RotateCwIcon, XIcon } from "@/components/icons";

import type { Photo } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ImageView } from "@/components/chat-media";

export type DraftPhoto = {
  id: string;
  name: string;
  url: string;
  photo?: Photo;
  file?: File;
  prepared?: File;
  error?: string;
  uploading?: boolean;
  phase?: string;
  progress?: number;
};

const isQueued = (item: DraftPhoto) => !item.photo && !item.uploading && !item.error;

function fileDetail(item: DraftPhoto) {
  if (item.error) return item.error;
  const size = item.photo?.sizeBytes ?? item.file?.size;
  const compact = size === undefined ? undefined : formatBytes(size);
  if (item.uploading) return [compact, item.phase].filter(Boolean).join(" · ");
  if (isQueued(item)) return [compact, "Waiting to upload…"].filter(Boolean).join(" · ");
  const extension = /\.([a-z0-9]{1,6})$/i.exec(item.name)?.[1]?.toUpperCase();
  return [extension, size === undefined ? undefined : formatBytes(size)]
    .filter(Boolean)
    .join(" · ");
}

type AttachmentProps = {
  item: DraftPhoto;
  removeDisabled: boolean;
  onRemove: () => void;
  onRetry: () => void;
  onOpen?: () => void;
};

// The 20px chip has a 44px pointer target.
const overlayButton =
  "relative size-5 rounded-full border border-border/70 bg-background/90 p-0 text-foreground shadow-xs backdrop-blur-sm hover:bg-background after:absolute after:-inset-3 [&_svg:not([class*=size-])]:size-3";

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function UploadProgress({ item }: { item: DraftPhoto }) {
  if (!item.uploading) return null;
  return (
    <>
      <span role="status" className="sr-only">
        {item.phase}
      </span>
      <span
        aria-hidden
        className="absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-full bg-background/80"
      >
        <span
          className={cn(
            "block h-full rounded-full bg-primary transition-[width] duration-200",
            item.progress === undefined && "w-1/3 animate-pulse",
          )}
          style={
            item.progress === undefined
              ? undefined
              : { width: `${Math.max(6, item.progress * 100)}%` }
          }
        />
      </span>
    </>
  );
}

/** A compact thumbnail; the existing ImageView opens the full original-aspect image. */
export function ComposerImage({ item, removeDisabled, onRemove, onRetry }: AttachmentProps) {
  return (
    <div
      data-slot="composer-image"
      title={item.error ?? item.name}
      className={cn(
        "relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-border/80 bg-muted/40",
        item.error && "border-destructive/50",
      )}
    >
      {item.url ? (
        <ImageView
          url={item.url}
          alt={item.name}
          className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          imageClassName={cn(
            "size-full object-contain transition-opacity",
            (item.uploading || item.error || isQueued(item)) && "opacity-60",
          )}
        />
      ) : (
        <span className="flex size-full items-center justify-center px-1 text-center text-xs text-muted-foreground">
          Preview unavailable
        </span>
      )}
      <UploadProgress item={item} />
      {item.error && (
        <>
          <span role="alert" className="sr-only">
            {item.name}: {item.error}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className={cn(overlayButton, "absolute bottom-1 left-1 text-destructive")}
            aria-label={`Retry ${item.name}`}
            onClick={onRetry}
          >
            <RotateCwIcon />
          </Button>
        </>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className={cn(overlayButton, "absolute top-1 right-1")}
        disabled={removeDisabled}
        aria-label={`Remove ${item.name}`}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/** Files read as cards: type tile, name and size or live status, so they never pass for images. */
export function ComposerFile({ item, removeDisabled, onRemove, onRetry, onOpen }: AttachmentProps) {
  const detail = fileDetail(item);
  return (
    <div
      data-slot="composer-file"
      className={cn(
        "relative flex h-14 w-52 max-w-full shrink-0 items-center gap-2 overflow-hidden rounded-lg border border-border/80 bg-muted/40 pr-1.5 pl-2",
        item.error && "border-destructive/50 bg-destructive/5",
      )}
    >
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground ring-1 ring-border/70",
          item.error && "text-destructive",
        )}
      >
        {item.uploading ? <Spinner className="size-4" /> : <FileTextIcon className="size-4" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            aria-label={`View ${item.name}`}
            className="truncate rounded-sm text-left text-ui font-medium text-foreground underline-offset-2 outline-none after:absolute after:inset-0 hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {item.name}
          </button>
        ) : (
          <span className="truncate text-ui font-medium text-foreground">{item.name}</span>
        )}
        <span
          role={item.error ? "alert" : item.uploading ? "status" : undefined}
          className={cn(
            "truncate text-xs text-muted-foreground tabular-nums",
            item.error && "text-destructive",
          )}
        >
          {detail}
        </span>
      </span>
      <span className="relative z-10 flex shrink-0 flex-col items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="rounded-full text-muted-foreground"
          disabled={removeDisabled}
          aria-label={`Remove ${item.name}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
        {item.error && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="rounded-full text-destructive"
            aria-label={`Retry ${item.name}`}
            onClick={onRetry}
          >
            <RotateCwIcon />
          </Button>
        )}
      </span>
      {item.uploading && item.progress !== undefined && (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-border/60">
          <span
            className="block h-full bg-primary transition-[width] duration-200"
            style={{ width: `${item.progress * 100}%` }}
          />
        </span>
      )}
    </div>
  );
}
