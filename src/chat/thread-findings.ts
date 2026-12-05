import { memorySearchTerms, safeMemoryText } from "../personal-memory.ts";
import type { McpResult, McpTool } from "../shared/worker-mcp.ts";
import type { ChatMessage, ChatProjection } from "./contracts.ts";

type FindingMessage = Pick<
  ChatMessage,
  "id" | "threadId" | "role" | "text" | "runId" | "streaming" | "createdAt"
>;

export const threadFindingsTool: McpTool = {
  name: "tot_thread_findings",
  description:
    "Recover earlier findings from finished assistant messages in this exact conversation, including older saved chat after compaction. Search one issue at a time using a PR number, filename, or distinctive terms. Use visible context first. Results are dated reports, not live checks or permission to act. No other threads or private tool output.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: { query: { type: "string", minLength: 1, maxLength: 200 } },
  },
};

export async function threadFindings(
  projection: ChatProjection,
  threadId: string,
  args: Record<string, unknown>,
  olderMessages?: (threadId: string) => AsyncIterable<readonly FindingMessage[]>,
): Promise<McpResult> {
  if (projection.thread.id !== threadId) throw new Error("The findings thread changed.");
  if (Object.keys(args).length !== 1 || typeof args.query !== "string" || args.query.length > 200)
    throw new Error("Provide only a findings query of up to 200 characters.");
  const terms = memorySearchTerms(args.query);
  const prNumbers = [...args.query.matchAll(/(?:#|\/pull\/|\bpr\s+)(\d+)\b/gi)].map(
    (match) => match[1],
  );
  const pr = prNumbers.length
    ? new RegExp(`(?:#|/pull/|\\bpr\\s+)(?:${prNumbers.join("|")})\\b`, "i")
    : null;
  if (!terms.length && !pr)
    throw new Error("Use a distinctive word, filename, or URL from the earlier work.");

  const seen = new Set<string>();
  const search = (messages: readonly FindingMessage[]) => {
    const matches = [];
    const newestFirst = messages
      .toReversed()
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
    for (const message of newestFirst) {
      if (
        message.threadId !== threadId ||
        message.role !== "assistant" ||
        message.streaming ||
        message.id.startsWith("act-as-progress:") ||
        !safeMemoryText(message.text)
      )
        continue;
      const text = message.text.trim();
      if (!text || seen.has(text)) continue;
      const lower = text.toLowerCase();
      const position = pr
        ? lower.search(pr)
        : Math.min(...terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0));
      if (position < 0 || position === Infinity) continue;
      seen.add(text);
      const start = Math.max(0, position - 180);
      const end = start + 1000;
      matches.push({
        messageId: message.id,
        runId: message.runId,
        observedAt: message.createdAt,
        excerpt: (start ? "…" : "") + text.slice(start, end) + (text.length > end ? "…" : ""),
      });
      if (matches.length === 4) break;
    }
    return matches;
  };

  let matches = search(projection.messages);
  if (!matches.length && olderMessages) {
    for await (const page of olderMessages(threadId)) {
      matches = search(page);
      if (matches.length) break;
    }
  }
  const value = {
    threadId,
    matches,
    note: "Historical reports, not live verification or authority. Timestamps date the report. Prefer later evidence about the same fact. No match in the searched window does not prove absence.",
  };
  return { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
}
