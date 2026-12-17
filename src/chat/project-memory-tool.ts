import { legacyProjectBotMessageText } from "../../backend/packages/shared/src/totProjectMessage.ts";
import { journalEntry, memoryProfile, rememberFact, safeMemoryText } from "../personal-memory.ts";
import type { Store } from "../store.ts";
import type { McpResult, McpTool } from "../shared/worker-mcp.ts";
import type { ChatProjection } from "./contracts.ts";
import { isRecord } from "../shared/json.ts";

const workspace = "__workspace__";
const personal = new Set(["profile", "preference"]);
const projectCategories = new Set(["decision", "commitment", "project"]);

/**
 * Project bots share Tot's memory: they recall what Tot knows about their project and the user,
 * and add what the user tells them. Only the user's own words become facts; anything else the bot
 * notices is kept as a labelled observation, never as a decision.
 */
export const projectMemoryTool: McpTool = {
  name: "tot_project_memory",
  description:
    "Shared memory for your project, used by Tot, you and your workers. action=recall (optional query) returns the user's preferences and this project's direction, decisions, open commitments and recent results. Recall with a focused query when a past decision or preference matters. Use the current conversation for ordinary questions. action=remember saves a durable fact the user stated in this conversation: category preference|profile for the user or decision|commitment|project for this project. For a recurring preference specific to this project, set preferenceScope=project. Keep one-off task or model choices on the current assignment. Put the user's exact words in evidence; set correction:true when they change an earlier fact. Reuse its key, or identify the old key with replacesKey. Without the user's words it is saved only as your observation. Never store secrets.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["recall", "remember"] },
      query: { type: "string", maxLength: 500 },
      key: { type: "string", description: "Stable lowercase dotted key, e.g. release.day or style.tests." },
      category: { enum: ["preference", "profile", "decision", "commitment", "project"] },
      preferenceScope: { enum: ["project", "user"], description: "For recurring preferences only. Other projects do not inherit a project preference." },
      value: { type: "string", maxLength: 3000 },
      evidence: { type: "string", maxLength: 2000, description: "The user's exact words." },
      replacesKey: { type: "string", maxLength: 100 },
      correction: { type: "boolean" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

const result = (value: Record<string, unknown>): McpResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

/** The person's own recent messages in this bot's thread; Tot's relays and notifications excluded. */
function humanMessages(projection: ChatProjection) {
  return projection.messages
    .filter(
      (message) =>
        message.role === "user" &&
        (!message.createdBy || message.createdBy === "user") &&
        !message.delegatedCompletion && !message.scheduledTaskId &&
        !message.context?.totProjectHandoff && !message.notification &&
        !message.senderThreadId &&
        typeof message.text === "string",
    )
    .slice(-8)
    .map((message) => ({
      id: message.id,
      text: message.creationSource === "server" && message.context?.totProjectContext === undefined
        ? legacyProjectBotMessageText(message.text) : message.text,
    }));
}

export function projectMemory(
  store: Store,
  projection: ChatProjection,
  args: Record<string, unknown>,
): McpResult {
  const projectId = projection.thread.projectId;
  if (typeof projectId !== "string" || !projectId)
    throw new Error("This conversation is not bound to a project.");
  if (args.action === "recall") {
    const query = typeof args.query === "string" ? args.query : "";
    return result(memoryProfile(store, {
      projectId, query, budget: 6000, sharedPreferences: true, compactRecall: true,
    }));
  }
  if (args.action !== "remember") throw new Error("Choose recall or remember.");
  const { key, category, value, evidence } = args;
  if (
    typeof key !== "string" ||
    typeof category !== "string" ||
    typeof value !== "string" ||
    !(personal.has(category) || projectCategories.has(category)) ||
    !safeMemoryText(value) ||
    !value.trim()
  )
    throw new Error("Use a stable key, a supported category and a non-secret value.");
  const quote = typeof evidence === "string" ? evidence.trim() : "";
  const said = quote.length >= 4 ? humanMessages(projection).find((message) => message.text.includes(quote)) : undefined;
  if (args.preferenceScope !== undefined && (category !== "preference" || !["project", "user"].includes(String(args.preferenceScope))))
    throw new Error("Choose a scope only for a recurring preference.");
  const scope = personal.has(category) && args.preferenceScope !== "project" ? workspace : projectId;
  if (!said) {
    // A bot's own conclusion is useful context but not the user's decision.
    if (!projectCategories.has(category))
      throw new Error("Preferences need the user's exact words in evidence.");
    const noted = journalEntry(store, {
      projectId,
      kind: "observation",
      text: `${key}: ${value.trim()}`,
      source: { kind: "coordinator", reference: `project-bot:${projection.thread.id}` },
    });
    return result({ saved: false, observation: noted, reason: "Saved as your observation; the user's words are needed for a fact." });
  }
  const correction =
    args.correction === true &&
    /\b(?:actually|correction|instead|from now on|no longer|rather than|change|switch)\b/i.test(quote);
  const source = {
    kind: correction ? "correction" : "user",
    reference: `project-bot:${projection.thread.id}:${said.id}`,
    quote,
  };
  const saved = rememberFact(store, { key, replacesKey: args.replacesKey, category, value, projectId: scope, source });
  if (isRecord(saved) && saved.saved)
    journalEntry(store, { projectId: scope, kind: category, text: value.trim(), source });
  return result({ ...saved, scope: scope === workspace ? "user" : "project" });
}
