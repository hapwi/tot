import { useState } from "react";
import { FilePreviewDialog, FileTile } from "@/components/chat/file-preview";
import { fileKind } from "@/lib/file-kinds";
import { localAttachment } from "@/lib/chat/attachment-draft";
import type { NativeDraftPhoto } from "@/lib/chat/draft";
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

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

// A hairline along the card's bottom edge, shared by image and file cards.
function UploadProgress({ item }: { item: DraftPhoto }) {
  if (!item.uploading) return null;
  return (
    <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-border/60">
      <span
        className={cn(
          "block h-full origin-left bg-primary transition-transform duration-150 ease-out motion-reduce:transition-none",
          item.progress === undefined && "w-1/3 animate-pulse",
        )}
        style={
          item.progress === undefined
            ? undefined
            : { width: "100%", transform: `scaleX(${Math.max(0.06, item.progress)})` }
        }
      />
    </span>
  );
}

/** A compact card; the existing ImageView opens the full original-aspect image. */
export function ComposerImage({ item, removeDisabled, onRemove, onRetry }: AttachmentProps) {
  const pending = item.uploading || item.error || isQueued(item);
  const metadata = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left leading-tight">
      <span className="truncate text-ui font-medium text-foreground">{item.name}</span>
      <span
        className={cn(
          "truncate text-xs text-muted-foreground tabular-nums",
          item.error && "text-destructive",
        )}
        role={item.error ? "alert" : item.uploading ? "status" : undefined}
      >
        {fileDetail(item)}
      </span>
    </span>
  );
  return (
    <div
      data-slot="composer-image"
      title={item.error ?? item.name}
      className={cn(
        "relative flex h-12 w-48 max-w-full shrink-0 items-center gap-2 overflow-hidden rounded-lg border border-transparent bg-background/65 pr-1.5 pl-2",
        item.error && "border-destructive/50 bg-destructive/5",
      )}
    >
      {item.url ? (
        <ImageView
          url={item.url}
          alt={item.name}
          className="shrink-0 cursor-zoom-in rounded-md outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/60 focus-visible:after:ring-inset"
          imageClassName={cn(
            "block size-8 rounded-md bg-muted object-cover ring-1 ring-border/70 transition-opacity",
            pending && "opacity-60",
          )}
        />
      ) : (
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground ring-1 ring-border/70"
        >
          <FileTextIcon className="size-4" />
        </span>
      )}
      {metadata}
      <span className="relative z-10 flex shrink-0 items-center gap-0.5">
        {item.error && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="rounded-lg text-destructive"
            aria-label={`Retry ${item.name}`}
            onClick={onRetry}
          >
            <RotateCwIcon />
          </Button>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="rounded-lg text-muted-foreground"
          disabled={removeDisabled}
          aria-label={`Remove ${item.name}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </span>
      <UploadProgress item={item} />
    </div>
  );
}

/** Files read as cards: type tile, name and size or live status, so they never pass for images. */
export function ComposerFile({ item, removeDisabled, onRemove, onRetry, onOpen }: AttachmentProps) {
  const detail = fileDetail(item);
  const [open, setOpen] = useState(false);
  const photo = localAttachment(item);
  const nativeId = (item.photo as NativeDraftPhoto | undefined)?.nativeAttachmentId;
  const attachment = { ...photo, id: nativeId ?? photo.id, type: "file" };
  return (
    <div
      data-slot="composer-file"
      className={cn(
        "relative flex h-12 w-48 max-w-full shrink-0 items-center gap-2 overflow-hidden rounded-lg border border-transparent bg-background/65 pr-1.5 pl-2",
        item.error && "border-destructive/50 bg-destructive/5",
      )}
    >
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground ring-1 ring-border/70",
          item.error && "text-destructive",
        )}
      >
        {item.uploading ? <Spinner className="size-4" /> : <FileTile kind={fileKind(item.name, photo.mimeType)} className="size-8 [&_svg]:size-4" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        {onOpen || photo.url || nativeId ? (
          <button
            type="button"
            onClick={onOpen ?? (() => setOpen(true))}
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
      <span className="relative z-10 flex shrink-0 items-center gap-0.5">
        {item.error && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="rounded-lg text-destructive"
            aria-label={`Retry ${item.name}`}
            onClick={onRetry}
          >
            <RotateCwIcon />
          </Button>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="rounded-lg text-muted-foreground"
          disabled={removeDisabled}
          aria-label={`Remove ${item.name}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </span>
      <UploadProgress item={item} />
      {open && <FilePreviewDialog attachment={attachment} source={nativeId ? undefined : photo.url} onClose={() => setOpen(false)} />}
    </div>
  );
}
