export type ImageGenerationStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
export type ImageGenerationState = { status: ImageGenerationStatus };
export type ActiveImageGeneration = {
  id: string;
  status: "pending" | "running";
  threadId: string;
  sourceMessageId?: string;
};
type ToolItem = { id?: unknown; type: string; toolName?: unknown; status?: unknown };

// Native tool identities only. A prompt, command, title or image-search result is never a signal.
const IMAGE_TOOLS = new Set([
  "image_gen.imagegen",
  "image_gen",
  "image_edit",
  "image_generate",
  "image_generation",
  "image_gen__imagegen",
  "mcp__image_gen__imagegen",
]);
export function imageGenerationState(item: ToolItem): ImageGenerationState | null {
  if (
    item.type !== "dynamic_tool" ||
    typeof item.toolName !== "string" ||
    !IMAGE_TOOLS.has(item.toolName)
  )
    return null;
  switch (item.status) {
    case "idle":
    case "pending":
    case "waiting":
      return { status: "pending" };
    case "running":
    case "completed":
    case "failed":
    case "cancelled":
      return { status: item.status };
    case "interrupted":
      return { status: "cancelled" };
    default:
      return null;
  }
}

/** Minimal live persona metadata. No tool input, output, prompt or private thread content. */
export function activeImageGenerations(
  items: readonly ToolItem[],
  threadId: string,
  sourceMessageId?: string,
): ActiveImageGeneration[] {
  return items.flatMap((item) => {
    const state = imageGenerationState(item);
    return typeof item.id === "string" &&
      item.id &&
      state &&
      (state.status === "pending" || state.status === "running")
      ? [
          {
            id: item.id,
            status: state.status,
            threadId,
            ...(sourceMessageId ? { sourceMessageId } : {}),
          },
        ]
      : [];
  });
}
