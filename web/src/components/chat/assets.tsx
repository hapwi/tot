import { useEffect, useState } from "react";
import type { ChatMethods } from "../../../../src/shared/chat-contracts.ts";
import { ImageView } from "@/components/chat-media";
import { useDirectChat } from "./chat-context";

type Resource = ChatMethods["assets.createUrl"]["input"]["resource"];

export function useChatAsset(resource: Resource) {
  const session = useDirectChat();
  const key = JSON.stringify(resource);
  const [value, setValue] = useState<{ key: string; url: string | null; error?: string }>();
  useEffect(() => {
    if (!session) return;
    let active = true;
    const refresh = () => {
      void session.thread.rpc
        .request("assets.createUrl", { resource: JSON.parse(key) })
        .then((result) => {
          const url = new URL(result.relativeUrl, location.origin);
          if (!result.relativeUrl.startsWith("/") || url.origin !== location.origin)
            throw new Error("The attachment address changed origin.");
          if (active) setValue({ key, url: url.href });
        })
        .catch(() => {
          if (active) setValue({ key, url: null, error: "Attachment unavailable" });
        });
    };
    refresh();
    const timer = setInterval(refresh, 25 * 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session, key]);
  return value?.key === key ? value : { key, url: null };
}

export function ChatAttachment({
  attachment,
}: {
  attachment: { id: string; name: string; mimeType: string; type: string };
}) {
  const { url, error } = useChatAsset({
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: "inline",
  });
  if (!url)
    return <span className="text-xs text-muted-foreground">{error ?? attachment.name}</span>;
  return attachment.type === "image" ? (
    <ImageView url={url} alt={attachment.name} />
  ) : attachment.mimeType.startsWith("video/") ? (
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
