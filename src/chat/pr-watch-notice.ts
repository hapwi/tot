import type { PublicChatMessage } from "./contracts.ts";

export function prWatchNotice(message: PublicChatMessage | undefined) {
  if (
    !message?.id.startsWith("message:pr-watch:") ||
    message.createdBy !== "agent" ||
    message.creationSource !== "server" ||
    message.role !== "user" ||
    message.notification?.source.kind !== "monitor" ||
    !message.notification.detail ||
    !message.notification.summary
  ) return;
  const url = URL.parse(message.notification.detail);
  if (
    !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
    /[<>]/.test(url.href)
  ) return;
  return {
    messageId: `tot-pr-watch:${message.id}`,
    text: `**Pull request update**\n\n${message.notification.summary} · <${url.href}>`,
  };
}
