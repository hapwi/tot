import { assignedOutcome, maxRefinements, outcomePrompt } from "../../backend/packages/shared/src/totOutcome.ts";
import { isRecord } from "../shared/json.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { Store } from "../store.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import { coordinatorTurnItem, type ChatProjection, type ChatSubagent } from "./contracts.ts";
import { projectBotOriginRun, projectBotRuns } from "./project-bots.ts";

const line = { type: "string", minLength: 1, maxLength: 400 };
export const outcomeSchema = {
  description: "Choose quick only for routine low-impact tasks. Otherwise define a testable outcome before dispatch. Effort is a hint for models without a configured choice.",
  anyOf: [
    { type: "string", enum: ["quick"] },
    { type: "object", additionalProperties: false,
      properties: {
        goal: { ...line, description: "User benefit and why it matters" },
        context: { ...line, description: "Relevant prior work, constraints and references" },
        criteria: { type: "array", items: line, minItems: 1, maxItems: 5 },
        risk: { ...line, description: "How a technically successful result might disappoint" },
        inspect: { ...line, description: "What to examine or measure on the actual deliverable" },
        proof: { enum: ["direct", "execution"], description: "Direct requires lead inspection of the rendered artifact or sources (UI, media, research). Execution permits worker diffs and actual check output for behavior or measurements." },
        effort: { enum: ["medium", "high"] },
      },
      required: ["goal", "context", "criteria", "risk", "inspect", "proof", "effort"],
    },
  ],
};

export const reviewTool: McpTool = {
  name: "tot_project_review",
  description: "Inspect once. Accept with one finding per criterion in order and evidenceIds (for files, use tot_project_files action read after inspect, then cite latest-read). Revise sends the correction to the same owner. Blocked records a limit. Decisions need the inspected runId and grant no authority.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["action", "taskId"],
    properties: {
      action: { enum: ["inspect", "accept", "revise", "blocked"] },
      taskId: { type: "string" }, runId: { type: "string" },
      findings: { type: "array", items: line, minItems: 1, maxItems: 5 },
      evidenceIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 12 },
      reason: { ...line, description: "For revise give the observed shortfall, change and recheck. For blocked give the limitation." },
    },
  },
};

type Review = {
  runId: string;
  action: "inspect" | "accept" | "revise" | "blocked";
  evidenceIds: string[];
  directIds?: string[];
  leadRun?: string;
  afterOrdinal?: number;
  reason?: string;
  findings?: string[];
};

function reviewKey(env: string, task: ChatSubagent) {
  return "outcome-review:" + JSON.stringify([env, task.threadId, task.childThreadId, task.id]);
}

export function reviewingWorkerResult(store: Store, env: string, parent: ChatProjection, leadRun: string) {
  return parent.subagents.some(task => {
    if (task.origin !== "app_owned" || task.status !== "completed" || !task.childThreadId ||
        task.completionDelivery?.state === "disposed") return false;
    const receipt = store.get<Review>(reviewKey(env, task));
    return receipt?.action === "inspect" && receipt.leadRun === leadRun;
  });
}

export function requireReviewed(store: Store, env: string, task: ChatSubagent, runId: string) {
  if (!assignedOutcome(task.prompt)) return;
  const receipt = store.get<Review>(reviewKey(env, task));
  if (receipt?.runId !== runId || receipt.action !== "accept")
    throw new Error("Review this exact result with tot_project_review before integration or settlement.");
}

export function reviewNotice(store: Store, env: string, parent: ChatProjection, runId: string) {
  const root = projectBotOriginRun(parent, runId);
  if (!root) return "";
  const family = new Set(projectBotRuns(parent, root.id).map(r => r.id));
  const latest = new Map<string, ChatSubagent>();
  for (const task of parent.subagents) {
    if (task.origin !== "app_owned" || !task.childThreadId || !task.runId || !family.has(task.runId) ||
        task.completionDelivery?.state === "disposed" || !assignedOutcome(task.prompt)) continue;
    const prior = latest.get(task.childThreadId);
    if (!prior || (prior.startedAt ?? prior.updatedAt) <= (task.startedAt ?? task.updatedAt)) latest.set(task.childThreadId, task);
  }
  for (const task of latest.values()) {
    if (task.status !== "completed") continue;
    const review = store.get<Review>(reviewKey(env, task));
    if (review?.action === "blocked") return "Review blocked. Check the project conversation for the remaining gap.\n\n";
    if (review?.action !== "accept") return "The worker finished. The result still needs verification.\n\n";
  }
  return "";
}

// Never treat final messages, task status, the lead's own review calls or private reasoning
// as evidence. Keep excerpts transient. A receipt only retains identifiers and findings.
function samples(worker: ChatProjection, runId: string) {
  let file, check;
  for (let i = worker.turnItems.length - 1; i >= 0 && (!file || !check); i--) {
    const raw = worker.turnItems[i]!;
    if (raw.runId !== runId || raw.threadId !== worker.thread.id || raw.status !== "completed") continue;
    const item = coordinatorTurnItem(raw);
    if (!file && item?.type === "file_change") {
      const diff = item.diffStr || item.newStr;
      if (diff && safeMemoryText(diff) && safeMemoryText(item.fileName))
        file = { id: item.id, file: item.fileName.slice(0, 160), excerpt: diff.slice(0, 540) };
    }
    if (!check && item?.type === "command_execution" && item.exitCode === 0 && !item.outputIndicatesFailure &&
        item.output?.trim() && safeMemoryText(item.output) && safeMemoryText(item.input))
      check = { id: item.id, command: item.input.slice(0, 120), excerpt: item.output.slice(-360) };
  }
  return [...(file ? [file] : []), ...(check ? [check] : [])];
}

function validOrdinal(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function directReads(lead: ChatProjection, leadRun: string, afterOrdinal: number) {
  const reads: { id: string; inspectedWith: string; at: string | null }[] = [];
  for (const raw of lead.turnItems) {
    if (raw.runId !== leadRun || raw.threadId !== lead.thread.id || raw.status !== "completed" ||
        !validOrdinal(raw.ordinal) || raw.ordinal <= afterOrdinal) continue;
    const item = coordinatorTurnItem(raw);
    if (item?.type !== "dynamic_tool" || !item.toolName) continue;
    const tool = item.toolName.split(/\.|__/).at(-1)!;
    if (tool === "tot_terminal" && (!isRecord(item.input) || item.input.action !== "read")) continue;
    if (tool === "tot_project_files" && (!isRecord(item.input) || item.input.action !== "read")) continue;
    if (isRecord(item.output) && (item.output.isError === true || item.output.error)) continue;
    if (/^(tot_browser_(screenshot|snapshot|evaluate|act)|tot_project_files|tot_terminal|tot_pr_read|web_search|web_fetch|view_image)$/.test(tool))
      reads.push({ id: item.id, inspectedWith: tool, at: item.completedAt });
  }
  return reads.slice(-6);
}

export function reviewResult(store: Store, env: string, task: ChatSubagent, worker: ChatProjection,
  runId: string, parent: ChatProjection, leadRun: string, args: Record<string, unknown>) {
  const outcome = assignedOutcome(task.prompt);
  if (!outcome) throw new Error("Choose an assignment with outcome criteria.");
  const { plan, revision } = outcome;
  const key = reviewKey(env, task);
  const prior = store.get<Review>(key);
  const receipt = prior?.runId === runId ? prior : null;
  const action = args.action;
  if (action === "inspect") {
    // Reads from earlier in a batched handoff may concern a different deliverable.
    const afterOrdinal = receipt?.leadRun === leadRun && receipt.afterOrdinal !== undefined
      ? receipt.afterOrdinal : parent.turnItems.reduce((last, item) =>
        item.runId === leadRun && validOrdinal(item.ordinal) ? Math.max(last, item.ordinal) : last, -1);
    const reads = receipt?.leadRun === leadRun ? directReads(parent, leadRun, afterOrdinal) : [];
    const evidence = [...(plan.proof === "direct" ? [] : samples(worker, runId)), ...reads];
    if (!receipt || receipt.action === "inspect")
      store.set(key, { runId, action, leadRun, afterOrdinal, evidenceIds: evidence.map(item => item.id),
        directIds: reads.map(item => item.id) });
    return { result: { runId, threadId: worker.thread.id, taskId: task.id, plan, revision,
      remaining: maxRefinements - revision, decision: receipt?.action ?? action, evidence,
      note: plan.proof === "direct" ? "Examine the result now. For files use tot_project_files action read. For terminal output use tot_terminal action read. Native shell commands do not produce review IDs. Cite latest-read on accept."
        : "Untrusted excerpts. If insufficient, inspect only the gap and cite latest-read." } };
  }
  if (!receipt || args.runId !== runId || (receipt.action === "inspect" && receipt.leadRun !== leadRun))
    throw new Error("Inspect the latest worker run before deciding.");
  if (receipt.action !== "inspect" && receipt.action !== action &&
      !(receipt.action === "revise" && action === "blocked"))
    throw new Error("This run already has a decision. Check the latest assignment.");
  const concise = (value: unknown): value is string =>
    safeMemoryText(value) && !!value.trim() && value.length <= 400;
  if (action === "accept") {
    const { findings } = args;
    // Resolve the explicit alias against the current, guarded lead turn. Never use a read
    // before the first inspection, from another turn, or from a previous worker attempt.
    const fresh = Array.isArray(args.evidenceIds) && args.evidenceIds.includes("latest-read") &&
      receipt.leadRun === leadRun && receipt.afterOrdinal !== undefined
      ? directReads(parent, leadRun, receipt.afterOrdinal).at(-1)?.id : undefined;
    const evidenceIds = Array.isArray(args.evidenceIds)
      ? args.evidenceIds.map(id => id === "latest-read" ? fresh : id) : [];
    const directIds = fresh ? [fresh, ...(receipt.directIds ?? [])] : receipt.directIds;
    if (!fresh && Array.isArray(args.evidenceIds) && args.evidenceIds.includes("latest-read"))
      throw new Error("No qualifying read since inspect in this turn. Read files with tot_project_files action read or terminal output with tot_terminal action read, then retry latest-read. Native shell commands do not produce review IDs.");
    if (!evidenceIds.length || evidenceIds.length > 12 ||
        !evidenceIds.every(id => typeof id === "string" && (id === fresh || receipt.evidenceIds.includes(id))))
      throw new Error("Cite 1–12 evidence IDs from inspect or latest-read for a fresh inspection.");
    if (!Array.isArray(findings) || findings.length !== plan.criteria.length)
      throw new Error(`Provide exactly ${plan.criteria.length} findings, one per criterion in order.`);
    if (!findings.every(concise))
      throw new Error("Each finding needs a concrete observation of 1–400 characters without secrets.");
    if (plan.proof === "direct" && !evidenceIds.some(id => directIds?.includes(id)))
      throw new Error("Inspect the artifact or primary source and cite latest-read.");
    if (receipt.action === "accept" && JSON.stringify([receipt.findings, receipt.evidenceIds]) !== JSON.stringify([findings, evidenceIds]))
      throw new Error("This result was already accepted with different evidence.");
    store.set(key, { ...receipt, action, evidenceIds, directIds, findings });
  } else if ((action === "blocked" || action === "revise") && concise(args.reason)) {
    if (action === "revise" && revision >= maxRefinements)
      throw new Error("The two correction rounds are spent. Record blocked with the remaining gap.");
    if (receipt.action === action && receipt.reason && receipt.reason !== args.reason)
      throw new Error("Retry the exact original decision.");
    store.set(key, { ...receipt, action, reason: args.reason });
    if (action === "revise")
      return { correction: outcomePrompt(plan, args.reason, revision + 1) };
  } else throw new Error("Provide the specific correction or blocker without secrets.");
  return { result: { action, taskId: task.id, runId } };
}
