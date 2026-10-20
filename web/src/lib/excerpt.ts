import type { ChatMessage } from "@/lib/api";

export function excerpt(message: ChatMessage) {
  const text = message.text
    .replace(/[#>*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (
    text ||
    (message.photos?.length === 1
      ? message.photos[0].name
      : message.photos?.length
        ? `${message.photos.length} attachments`
        : (message.artifacts?.[0]?.title ?? "Message"))
  );
}
