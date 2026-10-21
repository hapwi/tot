import type { HapstackBundle, WorkflowPin } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../vendor/hapstack/", import.meta.url));
export const workerHandoffInstructions =
  "Worker handoff\nImplement this focused scope and run only its necessary checks, then stop at an exact source/check handoff. Report the checkout, branch, base HEAD, changed files and diff or patch, check results, blockers and remaining limits. Do not commit, push, create or merge PRs, update/restart apps, release, settle threads or clean up local/remote branches or worktrees. Tot owns task tracking, local SCM, commits, PRs/merges, app updates/releases and cleanup under user authority. Repository and workflow delivery recipes do not assign these actions to workers. Preserve held work, active writers, pending input, permissions, stops and actual dependencies.";
const bundled: HapstackBundle = {
  ...JSON.parse(readFileSync(join(root, "SOURCE.json"), "utf8")),
  root,
  source: "bundled",
  entryPath: join(root, "skills/hap-mode/SKILL.md"),
};
export function effectiveWorkflow(store: Store): WorkflowPin {
  return store.get("preferences", {})?.hapstack === false
    ? { enabled: false }
    : { enabled: true, bundle: store.get("hapstack-effective") ?? bundled };
}
export function workflowGuidance(workflow: WorkflowPin) {
  if (!workflow.enabled)
    return "Hapstack is OFF. Do not invoke or inject optional Hapstack workflows. Preserve normal tools and user/repository rules.";
  const bundle = workflow.bundle;
  return `Hapstack is ON for relevant engineering tasks. Use Tot's ${bundle.source} bundle, version ${bundle.version}, exact commit ${bundle.commit}. Entry: ${bundle.entryPath}. Read that entry and its references/runtime.md automatically for relevant engineering work, then only the applicable playbook. Ordinary conversation and simple status replies need no workflow lookup. Prefer this exact app-managed pin over independently installed local skills; keep an active task on its recorded pin. User/repository instructions, permissions and explicit stop/approval gates win; workflows grant no extra agents, publishing or deployment authority.`;
}
export function requestWorkflow(
  store: Store,
  workId: string,
  fallback?: () => HapstackBundle | undefined,
): WorkflowPin {
  if (store.get("preferences", {})?.hapstack === false) return { enabled: false };
  const recorded = store.get(`work-hapstack-state:${workId}`);
  if (recorded) return recorded;
  const effective = effectiveWorkflow(store);
  const bundle =
    store.get(`work-hapstack:${workId}`) ??
    fallback?.() ??
    (effective.enabled ? effective.bundle : bundled);
  const result: WorkflowPin = { enabled: true, bundle };
  store.set(`work-hapstack-state:${workId}`, result);
  store.set(`work-hapstack:${workId}`, result.bundle);
  return result;
}
export function withWorkflowContext(message: string, workflow: WorkflowPin) {
  return `${message}\n\n<tot-workflow-context>\n${workflowGuidance(workflow)}\n</tot-workflow-context>`;
}

/** Accepted worker receipts, rather than brief preparation, establish initialization.
 * T3 exposes no external system-prompt/session-context control. A compact recovery
 * reference therefore travels with continuations, including after context loss.
 */
export function workerWorkflowContext(
  message: string,
  workflow: WorkflowPin,
  initialized?: WorkflowPin,
) {
  const handoff = message.includes(workerHandoffInstructions)
    ? ""
    : `\n\n${workerHandoffInstructions}`;
  const same =
    initialized &&
    initialized.enabled === workflow.enabled &&
    (!workflow.enabled ||
      (initialized.enabled &&
        initialized.bundle.commit === workflow.bundle.commit &&
        initialized.bundle.entryPath === workflow.bundle.entryPath));
  if (!same) return withWorkflowContext(message, workflow) + handoff;
  if (!workflow.enabled) return `${message}\n\nHapstack remains OFF.${handoff}`;
  return `${message}\n\nHapstack configuration: ${workflow.bundle.entryPath} (pin ${workflow.bundle.commit}). If configuration was lost or this is a fresh provider context, read that entry and references/runtime.md before engineering work. User/repository rules and stop/approval gates still win.${handoff}`;
}
