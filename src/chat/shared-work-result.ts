export function formatSharedWorkResult(value: object | string, format?: unknown) {
  if (typeof value === "string")
    return { isError: true as const, content: [{ type: "text" as const, text: value }] };

  const content = [{ type: "text" as const, text: JSON.stringify(value) }];
  return format === "compact" ? { content } : { content, structuredContent: value };
}
