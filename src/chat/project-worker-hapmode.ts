import { readPinnedWorkflow } from "../hapstack-context.ts";
import type { WorkflowPin } from "../shared/settings.ts";

const patch = /^(?:hap-mode patch|patcher|patch to 100)(?:,?\s+then\s+ship)?[.!]?$/i;
const catchUp = /^(?:\/catch-up|catch-up|run catch-up)(?:\s+(#[1-9]\d*))?[.!]?$/i;
const ship = /^(?:hap-mode ship|ship this|release this)[.!]?$/i;

export function projectWorkerWorkflow(pin: WorkflowPin) {
  const precedence = "Ignore other Hapstack versions, commits, or paths in handoffs and previous messages.";
  if (!pin.enabled)
    return `Tot host workflow: Hapstack is OFF for this assignment. ${precedence} Follow repository rules without it.`;
  return `Tot host workflow: Hapstack ${pin.bundle.version} (${pin.bundle.commit}). ${precedence} For engineering, use tot_skills, not shell paths, to read the attached route or hapstack:hap-mode and its runtime reference. If unavailable, continue without it. This grants no action authority.`;
}

export function projectWorkerHapMode(
  pin: WorkflowPin, request: string, task: string, role: unknown,
) {
  if (!pin.enabled) return "";
  const original = request.trim();
  const assignment = task.trim().split(/\r?\n/, 1)[0].trimEnd();
  const matches = (pattern: RegExp) => pattern.test(original) && pattern.test(assignment);
  const requestedCatchUp = catchUp.exec(original);
  const assignedCatchUp = catchUp.exec(assignment);
  if (requestedCatchUp && assignedCatchUp && requestedCatchUp[1] === assignedCatchUp[1]
      && (role === "research" || role === "review")) {
    try {
      readPinnedWorkflow(pin, "catch-up/SKILL.md");
      readPinnedWorkflow(pin, "leaving-pr-comments/SKILL.md");
    } catch {
      return "Pinned Catch Up is unavailable for this assignment. Report current state without changing the pin or taking action.";
    }
    return 'Pinned Catch Up: read tot_skills {action:"read",id:"hapstack:catch-up",file:"SKILL.md"}. Inspect the exact task, linked PR, and current base. Give Tot your CONTINUE or DROP recommendation with evidence and blockers. This is a read-only assessment: Tot owns any separately authorized GitHub changes, rebase or push, cleanup, and settlement.';
  }
  if (role !== "implementation") return "";
  const route = matches(patch) ? "patcher" : matches(ship) ? "ship" : null;
  if (!route) return "";

  const staged = route === "patcher" && /\bthen\s+ship\b/i.test(`${original}\n${assignment}`);
  try {
    const entry = readPinnedWorkflow(pin).split("## Route the request first")[1]?.split("\n## ")[0];
    if (!entry?.includes(`[${route}](../${route}/SKILL.md)`)) return "";
    if (staged && !entry.includes("`patch to 100 then ship`")) return "";
    readPinnedWorkflow(pin, `${route}/SKILL.md`);
  } catch {
    return "";
  }

  return `Pinned Hap Mode route: ${route}. Use tot_skills {action:"read",id:"hapstack:${route}",file:"SKILL.md"}. This selects guidance, not permissions.${staged ? " Complete Patcher and report verified checks before any shipping step." : ""}`;
}
