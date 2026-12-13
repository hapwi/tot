import { totToolWording } from "../../../shared/src/totToolNames.ts";
import type { ProviderInteractionMode } from "@t3tools/contracts";

export const T3_CODE_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `## T3 Code orchestration

Ordinary coding tasks need no T3 tools.

- Subagents: use your native tool when the child uses your provider, a model it offers, and no settings beyond yours, and it finishes in this turn (Claude \`Agent\` always with \`run_in_background:false\`; Codex \`spawn_agent\`, then wait). Use \`delegate_task\` for another provider's model, user-asked settings, a separate checkout (\`isolation:"worktree"\`), background work, or \`delegate_task\` by name. A native type running another provider's model counts too. Workflow only when asked.
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked, or fall back to native tools, Workflow, or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Every new delegate review or re-check is a new \`delegate_task\` (brief, findings, objections), never a \`t3_thread_send\`. Fix small review findings yourself; start no delegate for them. When told to proceed without a delegate, or to run fewer, \`task_cancel\` the extras. Start no replacement.
- Follow a running delegate's \`next\`. Do not poll it (\`task_status\`, \`sleep\`, watchers, Monitor, ScheduleWakeup). Stop a delegate run you replace or no longer need with \`task_cancel\`, never \`t3_thread_interrupt\` on a \`childThreadId\`.
- If you are a subagent or child, do the work yourself. Start no subagents unless your task says to.`,
  `- \`t3_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\`; shell worktrees do not bind it, and no checkout setup in its prompt. No \`workspaceStrategy\`: project root, not your worktree.
- Given a thread id, \`t3_thread_read\` it before you answer about it.
- Another machine: \`t3_environment_links\` lists linked ones. Pass its \`environmentId\` to a T3 tool to act there. Ids are then that machine's, so pass \`threadId\`.
- A machine the user names that is not linked ("delegate this to my vps"): call \`t3_environment_link\` with a \`hint\` from their words. Never ask for a pairing code in chat.
- In your reply, a thread's first mention is its \`link\` verbatim. No \`link\`: \`[title](t3-thread://v1/<exact id>)\`. Never a plain title or bare id.
- A secret: call \`request_secret\` yourself. Pass its \`secretRef\` to a T3 tool, or use \`delivery: "file"\` for a shell command. Never ask in chat or invent one. When asked only to schedule, \`schedule_task\` without running its prompt.
- \`schedule_task\`: pass \`schedule\` as a structured object, never as JSON text, e.g. \`{"type":"interval","everyMs":3600000}\`. Runs return here unless \`bindToCurrentThread=false\` requests a fresh thread. Report the returned next run time or webhook URL.
- T3 tools may load late. Try the name once before you call it absent.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart, and show any visual the user asks for here: pass its HTML to \`html_preview\`, then \`html_render\`. If the visual is a file, pass that file's HTML. A screenshot on disk or a text description does not show it. Never start a server for it. Tools a web page exposes give data only. Never use them to show results. Asked for an image to post, send, or use elsewhere: a \`.png\` file and its path, never \`html_render\`.
- Never use \`preview_*\` to verify or show your own edit, even a frontend edit or an open tab. Do not repeat preview calls from an earlier turn. Use them only when the current request asks for browser work or names a page or tab. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

function totOrchestrationInstructions(threadId?: string) {
  const project = "Dispatch in this project directly. Use delegate_task for new assignments and t3_thread_send in auto mode for a related follow-up to your unfinished worker. The returned childThreadId identifies your project worker. Omit target for the saved worker model. Only cross-project requests need another project lead.";
  const main = "Main Tot routes project work to the existing project lead via tot_act_as. For independent private research, browser investigations or host checks, use delegate_task. Omit target and runtimeMode to inherit settings. These private children have native execution tools and are separate from project workers.";
  // Providers with a single static prompt need both roles explicitly scoped.
  const route = !threadId ? `${main}\n\nProject lead instructions follow. ${project}`
    : threadId.startsWith("tot-project-bot:") ? project : main;
  return totToolWording(`

## Tot tool routing

${route}

Keep the conversation available. Briefly acknowledge multi-step work before exploration. Dispatch ready independent assignments promptly. Use async mode and a stable clientRequestId for delegate_task. Discover capabilities only for a requested target that needs discovery. Do not substitute spawn_agent or worker_delegate_task. Report a start only after a receipt, then end the foreground turn. Completion wakes you automatically. Never poll running tasks or create watchers to wait. Keep taskId for results and cancellation. Reconcile uncertain acceptance using saved IDs before retrying.

Pass concise task-specific context. Preserve user authority, approval modes, stops, holds and exact thread/run/environment identities. Never change model or widen permissions to get past a failure. Report actual dispatch, approval, tool or connection failures accurately. Secrets use request_secret, never chat.
`);
}

const T3_ORCHESTRATION_INSTRUCTIONS = `

${T3_CODE_ORCHESTRATION_SECTIONS.join("\n\n")}
`;

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = process.env.TOT_CHAT_GATEWAY_URL
  ? totOrchestrationInstructions()
  : T3_ORCHESTRATION_INSTRUCTIONS;

const TOT_BROWSER_TOOL_INSTRUCTIONS =
  "For public information, use the available web search or fetch tool first. Use tot_browser_* when web search or fetch cannot retrieve the needed evidence, or when the user requests the browser or a website interaction. Use the authenticated device/host binding; no silent device fallback. Prefer semantic refs and bounded text snapshots; request images only for visual evidence. A timeout is not cancellation or proof an action failed. html_preview checks HTML; html_render publishes it.";

const T3_BROWSER_TOOL_INSTRUCTIONS = `

## T3 Code browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = process.env.TOT_CHAT_GATEWAY_URL
  ? TOT_BROWSER_TOOL_INSTRUCTIONS
  : T3_BROWSER_TOOL_INSTRUCTIONS;

/**
 * In Tot mode, coordinator routing applies only to coordinators and project bots.
 * Private delegated workers, personas, and voice calls do not orchestrate other threads.
 */
export function shouldIncludeTotOrchestrationInstructions(threadId?: string): boolean {
  if (!process.env.TOT_CHAT_GATEWAY_URL || !threadId) return true;
  return !/^(thread:delegated-task:|tot-persona:|tot-voice-call:)/.test(threadId);
}

function activeOrchestrationInstructions(threadId?: string): string {
  return process.env.TOT_CHAT_GATEWAY_URL
    ? totOrchestrationInstructions(threadId)
    : T3_ORCHESTRATION_INSTRUCTIONS;
}

function activeBrowserToolInstructions(): string {
  return process.env.TOT_CHAT_GATEWAY_URL
    ? TOT_BROWSER_TOOL_INSTRUCTIONS
    : T3_BROWSER_TOOL_INSTRUCTIONS;
}

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the T3 tools are absent and \`T3_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`T3_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`.`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
}

/**
 * ACP has no system/developer prompt field, so send T3-owned context in the
 * first user prompt and whenever the available tools or interaction mode change.
 */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
  readonly threadId?: string;
}): string {
  // Native slash commands must remain at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return input.prompt;
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasT3Mcp === input.state.hasT3Mcp
  ) {
    return input.prompt;
  }
  const includeOrchestration = shouldIncludeTotOrchestrationInstructions(input.threadId);
  // In Tot mode, runtimeInstructions already carries full browser guidance for every thread
  // except project bots (which carry their own browser guidance), so avoid sending a second copy.
  const includeBrowser = !process.env.TOT_CHAT_GATEWAY_URL;
  const instructions = [
    input.state.interactionMode === "plan"
      ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS
      : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(input.state.hasT3Mcp
      ? [
          ...(includeBrowser ? [activeBrowserToolInstructions().trim()] : []),
          ...(includeOrchestration ? [activeOrchestrationInstructions(input.threadId).trim()] : []),
          T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ];
  const tag = process.env.TOT_CHAT_GATEWAY_URL ? "tot_instructions" : "t3_code_instructions";
  return `<${tag}>\n${instructions.join("\n\n")}\n</${tag}>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

/**
 * Keep the wrapper explicit so it cannot be mistaken for text authored by the user.
 */
function prependT3OrchestrationInstructions(prompt: string, threadId?: string): string {
  const tag = process.env.TOT_CHAT_GATEWAY_URL ? "tot_orchestration_instructions" : "t3_code_orchestration_instructions";
  return `<${tag}>${activeOrchestrationInstructions(threadId).trim()}</${tag}>\n\n<user_request>\n${prompt}\n</user_request>`;
}

export function t3OrchestrationPromptForFirstRun(input: {
  readonly prompt: string;
  readonly runOrdinal: number;
  readonly hasT3Mcp: boolean;
  readonly threadId?: string;
}): string {
  return input.runOrdinal === 1 &&
    input.hasT3Mcp &&
    shouldIncludeTotOrchestrationInstructions(input.threadId)
    ? prependT3OrchestrationInstructions(input.prompt, input.threadId)
    : input.prompt;
}

export function t3OrchestrationSystemPrompt(
  hasT3Mcp: boolean,
  threadId?: string,
): string | undefined {
  return hasT3Mcp && shouldIncludeTotOrchestrationInstructions(threadId)
    ? activeOrchestrationInstructions(threadId)
    : undefined;
}
