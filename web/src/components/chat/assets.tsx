import { useEffect, useState } from "react";
import type { ChatMethods } from "../../../../src/shared/chat-contracts.ts";
import { ImageView } from "@/components/chat-media";
import type { ChatSession } from "@/lib/chat/session";
import { useDirectChat } from "./chat-context";

type Resource = ChatMethods["assets.createUrl"]["input"]["resource"];
type AssetValue = { key: string; url: string | null; error?: string };
type CachedAsset = { expiresAt: number; value?: AssetValue; pending: Promise<AssetValue> };
const assetUrls = new WeakMap<ChatSession, Map<string, CachedAsset>>();
const REFRESH_MS = 25 * 60000;

function sessionAssets(session: ChatSession) {
  let cache = assetUrls.get(session);
  if (!cache) assetUrls.set(session, (cache = new Map()));
  return cache;
}

/** Attachment URLs survive virtualized row remounts, within their session and signed expiry. */
function resolveAsset(session: ChatSession, key: string) {
  const cache = sessionAssets(session);
  const known = cache.get(key);
  if (known && known.expiresAt > Date.now()) return known.pending;
  const entry: CachedAsset = {
    expiresAt: Date.now() + REFRESH_MS,
    pending: session.thread.rpc
      .request("assets.createUrl", { resource: JSON.parse(key) })
      .then((result) => {
        const url = new URL(result.relativeUrl, location.origin);
        if (!result.relativeUrl.startsWith("/") || url.origin !== location.origin)
          throw new Error("The attachment address changed origin.");
        entry.expiresAt = Math.min(entry.expiresAt, Number(result.expiresAt) - 60000);
        entry.value = { key, url: url.href };
        return entry.value;
      })
      .catch((error) => {
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
      }),
  };
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > 256) cache.delete(cache.keys().next().value!);
  return entry.pending;
}

export function useChatAsset(resource: Resource) {
  const session = useDirectChat();
  const key = JSON.stringify(resource);
  const [value, setValue] = useState<AssetValue>();
  useEffect(() => {
    if (!session) return;
    let active = true;
    const refresh = () => {
      void resolveAsset(session, key)
        .then((result) => {
          if (active) setValue(result);
        })
        .catch(() => {
          if (active) setValue({ key, url: null, error: "Attachment unavailable" });
        });
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session, key]);
  const cached = session && sessionAssets(session).get(key);
  return cached && cached.expiresAt > Date.now() && cached.value
    ? cached.value
    : value?.key === key
      ? value
      : { key, url: null };
}

export function ChatAttachment({
  attachment,
  variant = "thumbnail",
}: {
  variant?: "thumbnail" | "preview";
  attachment: { id: string; name: string; mimeType: string; type: string };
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
          <ImageView url={url} alt={attachment.name}
            className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            imageClassName="block size-full object-contain" />
        ) : (
          <span role="status" className="flex size-full items-center justify-center px-2 text-center text-xs text-muted-foreground">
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
  return attachment.mimeType.startsWith("video/") ? (
    <video
      src={url}
      controls
      playsInline
      preload="metadata"
      className="max-h-96 max-w-full rounded-xl"
    />
  ) : (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="inline-flex rounded-lg border px-3 py-2 text-sm underline underline-offset-4"
    >
      {attachment.name}
    </a>
  );
}
