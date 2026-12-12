import { ContextSizes, ToolCatalog, toolGroup } from "./context-details.ts";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

type Reading = {
  used: number; input: number | null; cached: number | null;
  output: number | null; reasoning: number | null; updated: string;
};

// Only resolve the active provider's strong UUIDv7. Never accept a path from
// the client, search other sessions for a usage match, or follow file links.
async function rollout(home: string, id: string) {
  const created = new Date(parseInt(id.replaceAll("-", "").slice(0, 12), 16));
  const local = new Date(created.getTime() - created.getTimezoneOffset() * 60000);
  for (const date of new Set([local, created].map(d => d.toISOString().slice(0, 10)))) {
    const folder = join(home, "sessions", ...date.split("-"));
    const names = await readdir(folder, { withFileTypes: true }).catch(() => []);
    const file = names.find(f => f.isFile() && f.name.startsWith("rollout-") && f.name.endsWith("-" + id + ".jsonl"));
    if (file) return open(join(folder, file.name), constants.O_RDONLY | constants.O_NOFOLLOW);
  }
}

type Item = {
  type: string; name?: string; role?: string; call_id?: string;
  tools?: Parameters<ToolCatalog["update"]>[0]; arguments?: string; input?: string; output?: unknown;
  content?: { text?: string }[];
};

// The UI projection is paged and omits tool schemas and instructions. Replay
// only the matching native history up to the provider reading. Return sizes
// and fixed labels only, never message contents, tool names or arguments.
export async function codexContext(id: string, reading: Reading,
  home = process.env.CODEX_HOME || join(homedir(), ".codex")) {
  const at = Date.parse(reading.updated);
  if (!Number.isFinite(at) || !/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) return;
  const file = await rollout(home, id).catch(() => undefined);
  if (!file) return;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024) return;
    let report = new ContextSizes();
    const calls = new Map<string, [string, string]>();
    let base = "";
    let baseSeen = false;
    const catalog = new ToolCatalog();
    let thinking = 0;
    let previousTotal = 0;
    function add(item: Item) {
      switch (item.type) {
        case "additional_tools":
          if (Array.isArray(item.tools)) catalog.update(item.tools);
          break;
        case "message":
          for (const { text } of item.content ?? []) {
            if (!text) continue;
            const setup = item.role === "developer" || item.role === "system";
            if (setup && text === base) {
              if (baseSeen) continue;
              baseSeen = true;
            }
            const label = setup && text.trimStart().startsWith("<skills_instructions>") ? "Skills"
              : setup ? "System" : text.startsWith("# AGENTS.md instructions") ? "Project context" : "Messages";
            const part = label === "Messages" ? (item.role === "assistant" ? "Assistant" : "User")
              : label === "Skills" ? "Skill instructions" : label === "Project context" ? "Workspace rules"
              : text === base ? "Base instructions" : item.role === "developer" ? "Developer instructions" : "System instructions";
            report.add(label, part, text);
          }
          break;
        case "function_call":
        case "custom_tool_call": {
          const name = item.name ?? "";
          const label = ["exec_command", "write_stdin", "shell", "shell_command"].includes(name)
            ? "Shell" : name === "apply_patch" ? "Files" : name === "exec" ? "Code Mode" : "Tools";
          const part = label === "Tools" ? toolGroup(name) : label === "Code Mode" ? "Code cells"
            : label === "Files" ? "Patches" : name === "write_stdin" ? "Process input" : "Commands";
          if (item.call_id) calls.set(item.call_id, [label, part]);
          report.add(label, part, item.arguments ?? item.input ?? "{}");
          break;
        }
        case "function_call_output":
        case "custom_tool_call_output": {
          const [label, part] = calls.get(item.call_id ?? "") ?? ["Tools", "Other results"];
          report.add(label, part, item.output, 0);
          break;
        }
      }
    }
    let verified = false;
    for await (const line of file.readLines({ end: stat.size - 1 })) {
      if (!line.trim()) continue;
      const { type, payload, timestamp } = JSON.parse(line);
      if (!verified) {
        if (type !== "session_meta" || payload.id !== id) return;
        verified = true;
        base = payload.base_instructions?.text ?? "";
      } else if (type === "compacted") {
        report = new ContextSizes();
        calls.clear();
        baseSeen = false;
        thinking = 0;
        if (payload.replacement_history?.length) {
          for (const item of payload.replacement_history) add(item);
        } else report.add("Summary", "Compacted history", payload.message);
      } else if (type === "response_item") add(payload);
      else if (type === "event_msg" && payload.type === "token_count") {
        const usage = payload.info?.last_token_usage;
        if (!usage) continue;
        // Rate-limit refreshes can repeat the same usage event. Encrypted
        // reasoning payload lengths have no relationship to token counts.
        const total = payload.info.total_token_usage?.total_tokens;
        if (total > previousTotal && Number.isSafeInteger(usage.reasoning_output_tokens)) {
          thinking += Math.max(0, usage.reasoning_output_tokens);
          previousTotal = total;
        }
        if (!(Math.abs(Date.parse(timestamp) - at) <= 5000) || usage.total_tokens !== reading.used ||
            usage.input_tokens !== reading.input || usage.output_tokens !== reading.output ||
            (reading.cached !== null && reading.cached !== usage.cached_input_tokens) ||
            (reading.reasoning !== null && reading.reasoning !== usage.reasoning_output_tokens)) continue;
        if (!baseSeen) report.add("System", "Base instructions", base);
        catalog.include(report);
        if (report.sizes.size) return { report, thinking: Math.max(thinking, reading.reasoning ?? 0) };
        return;
      }
    }
  } catch {
    // Missing, rotating or incompatible logs leave the transcript estimate intact.
  } finally {
    await file.close();
  }
}
