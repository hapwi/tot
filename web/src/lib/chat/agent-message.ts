/** Keep system notifications readable and fold native agent handoffs into their own row. */
export function isAgentMessage(
  source?: { createdBy?: string | null; creationSource?: string | null; delegatedCompletion?: unknown } | null,
) {
  return source?.createdBy === "agent" && (source.creationSource !== "server" || source.delegatedCompletion != null);
}
export function agentMessageSummary(text: string) {
  const lines = text
    .split("\n")
    .map((line) => line.trim().replace(/^#+\s*/, ""))
    .filter(Boolean);
  const first = lines[0] ?? "";
  const summary =
    /^(?:Intended behavior|User questions to answer|Relevant context|Worker handoff)$/i.test(first)
      ? (lines[1] ?? first)
      : first;
  return summary.replace(/^-\s*/, "").slice(0, 180) || "Message";
}
