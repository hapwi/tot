import { readPinnedWorkflow } from "../hapstack-context.ts";
import type { WorkflowPin } from "../shared/settings.ts";

const patch = /^(?:hap-mode patch|patcher|patch to 100)(?:,?\s+then\s+ship)?[.!]?$/i;
const ship = /^(?:hap-mode ship|ship this|release this)[.!]?$/i;

export function projectWorkerHapMode(
  pin: WorkflowPin, request: string, task: string, role: unknown,
) {
  if (!pin.enabled) return "Hapstack is off for this assignment. Follow repository rules without it.";
  if (role !== "implementation") return "";
  const original = request.trim();
  const assignment = task.trim().split(/\r?\n/, 1)[0].trimEnd();
  const matches = (pattern: RegExp) => pattern.test(original) && pattern.test(assignment);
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
