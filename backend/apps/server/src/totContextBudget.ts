// Leave room for tool output and a native summary. Never guess a window or
// override a configured threshold (including an explicit zero).
export function totCompactAt(window: number | null | undefined, configured: unknown, claude = false) {
  if (configured != null || !window || !Number.isSafeInteger(window) || window < 1) return undefined;
  const tokens = Math.floor(window * 0.85);
  if (tokens < 1 || (claude && (tokens < 100_000 || tokens > 1_000_000))) return undefined;
  return tokens;
}
