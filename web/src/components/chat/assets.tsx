import { FileDownload } from "@/components/file-download";
import { ImageView } from "@/components/chat-media";
import { useChatAsset } from "@/hooks/use-chat-asset";
import { FileCard } from "./file-preview";
export { useChatAsset } from "@/hooks/use-chat-asset";

export function ChatAttachment({
  attachment,
  variant = "thumbnail",
}: {
  variant?: "thumbnail" | "preview";
  attachment: { id: string; name: string; mimeType: string; type: string; sizeBytes?: number | null };
}) {
  if (attachment.type !== "image" && !attachment.mimeType.startsWith("video/"))
    return <FileCard attachment={attachment} />;
  return <MediaAttachment attachment={attachment} variant={variant} />;
}

function MediaAttachment({ attachment, variant }: {
  attachment: Parameters<typeof ChatAttachment>[0]["attachment"];
  variant: "thumbnail" | "preview";
}) {
  const { url, error } = useChatAsset({
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: "inline",
  });
  if (attachment.type === "image" && variant === "preview")
    return (
      <div className="aspect-[3/2] w-full max-w-[36rem] overflow-hidden rounded-lg border border-border/80 bg-background/70">
        {url ? (
          <ImageView
            url={url}
            alt={attachment.name}
            className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            imageClassName="block size-full object-contain"
          />
        ) : (
          <span
            role="status"
            className="flex size-full items-center justify-center px-2 text-center text-xs text-muted-foreground"
          >
            {error ?? "Loading image…"}
          </span>
        )}
      </div>
    );
  if (attachment.type === "image")
    return (
      // T3 TimelineUserMessageRow uses a 210px two-column grid with 4:3 attachment tiles.
      // Reserve the tile even before its signed URL arrives so recycled rows keep their height.
      <div className="aspect-[4/3] w-[101px] max-w-full overflow-hidden rounded-lg border border-border/80 bg-background/70">
        {url ? (
          <ImageView
            url={url}
            alt={attachment.name}
            className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            imageClassName="block size-full object-cover"
          />
        ) : (
          <span className="flex size-full items-center justify-center px-2 text-center text-xs break-words text-muted-foreground">
            {error ?? attachment.name}
          </span>
        )}
      </div>
    );
  if (!url)
    return <span className="text-xs text-muted-foreground">{error ?? attachment.name}</span>;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <video
        src={url}
        controls
        playsInline
        preload="metadata"
        className="max-h-96 max-w-full rounded-xl"
      />
      <FileDownload url={url} name={attachment.name} />
    </div>
  );
}
