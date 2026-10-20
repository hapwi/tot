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

/** The message is already sent: a failed link offers a link-only retry, or the owning assignment when another window holds it. */
export type NativeInputLinkFailure =
  | { input: NativeInputReference; retry: true; detail: string }
  | { input: NativeInputReference; retry: false; workId: string };

export async function linkNativeInput(
  input: NativeInputReference,
  dependencies: {
    clientToken: () => Promise<string>;
    post: (path: string, input: object) => Promise<unknown>;
  },
): Promise<NativeInputLinkFailure | null> {
  try {
    const result = (await dependencies.post("/api/chat/input-client", {
      ...input,
      clientToken: await dependencies.clientToken(),
    })) as { associated?: boolean; workId?: string } | undefined;
    return result?.associated === false && typeof result.workId === "string"
      ? { input, retry: false, workId: result.workId }
      : null;
  } catch (error) {
    return {
      input,
      retry: true,
      detail: error instanceof Error ? error.message : "Connection failed.",
    };
  }
}
