// Protocol fixture for host tests. Not packaged as a client.
export type NativeInputReference = { id: string; environmentId: string; threadId: string };

export function nativeFollowUpDefault<T extends string | undefined>(
  threadId: string | undefined,
  configured: T,
): T | "steer" {
  return threadId?.startsWith("tot-chat:") ? "steer" : configured;
}

export function nativeDispatchReference(command: {
  environmentId: string;
  input: { threadId: string; message?: { role?: unknown; messageId?: unknown } };
}) {
  const message = command.input.message;
  if (
    message?.role !== "user" ||
    typeof message.messageId !== "string" ||
    !message.messageId.trim()
  )
    return null;
  return {
    environmentId: command.environmentId,
    threadId: command.input.threadId,
    messageId: message.messageId,
  };
}

export function nativeInputReference(
  data: { messageId?: unknown; environmentId?: unknown; threadId?: unknown },
  session: { environmentId?: string | undefined; threadId?: string | undefined } | null | undefined,
): NativeInputReference | null {
  if (
    !session ||
    typeof session.environmentId !== "string" ||
    typeof session.threadId !== "string" ||
    typeof data.messageId !== "string" ||
    !data.messageId.trim() ||
    data.messageId.length > 1000 ||
    data.environmentId !== session.environmentId ||
    data.threadId !== session.threadId
  )
    return null;
  return { id: data.messageId, environmentId: session.environmentId, threadId: session.threadId };
}

/** Link-only transport failures may retry quietly; another window owning a link is not a send failure. */
export type NativeInputLinkFailure = { input: NativeInputReference; retry: true; detail: string };

export async function linkNativeInput(
  input: NativeInputReference,
  dependencies: {
    clientToken: () => Promise<string>;
    post: (path: string, input: object) => Promise<unknown>;
  },
): Promise<NativeInputLinkFailure | null> {
  try {
    await dependencies.post("/api/chat/input-client", {
      ...input,
      clientToken: await dependencies.clientToken(),
    });
    // A retained work-area owner is transport provenance, not a task for the user to open.
    return null;
  } catch (error) {
    return {
      input,
      retry: true,
      detail: error instanceof Error ? error.message : "Connection failed.",
    };
  }
}
