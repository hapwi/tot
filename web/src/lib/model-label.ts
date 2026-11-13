/** Compact presentation only; model IDs and provider requests retain their exact identity. */
export function compactModelLabel(label: string): string {
  const name = label
    .trim()
    .replace(/^(?:GPT[-\s]*|Claude\s+|Gemini\s+|Grok\s+|OpenAI\s+|Anthropic\s+)/i, "");
  return (name || label).replace(/(\d)[-_](?=[A-Za-z])/g, "$1 ").replace(/[-_](?=[A-Z])/g, " ");
}
