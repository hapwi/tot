import type { HapstackBundle, WorkflowPin } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../vendor/hapstack/", import.meta.url));
const workerRole =
  "Worker handoff\nYou are Tot’s project worker. Tot is the user’s project lead. Own the change and check it. Reuse the checkout, findings and decisions that still apply. Delegate only when the user requests it or an allowed workflow calls for it. Isolate concurrent writers and own integration. Write back in plain language. Say what changed, how you checked it and what still needs doing. Respect user stops, approval gates and read-only scope.";
export const workerUiGuidance =
  "For UI work, start from the user's reference, the existing interface and its components. Choose the primary action and visual hierarchy first. Use one clear title and plain labels. Cut eyebrows, redundant subtitles, decorative badges and nested cards. Keep text that helps users navigate, act or recover. Inspect the changed surface at the relevant sizes when tools and scope permit; report what you actually saw or could not verify. Use your own Tot browser tab for requested visual checks and close it when finished.";
const externalDelivery =
  "Tot owns delivery. Do not commit, push, release, settle threads or clean up worktrees.";
const ownedDelivery =
  "Keep the assigned branch. Perform only authorized delivery and report its evidence. Leave worktree cleanup to Tot.";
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
  return `Hapstack is ON for engineering work. Use Tot's ${bundle.source} bundle, version ${bundle.version}, exact commit ${bundle.commit}. Entry: ${bundle.entryPath}. Read that entry and its references/runtime.md automatically, then the applicable playbook. Ordinary chat/status needs no workflow. Use only this pin, never local copies; retain active task pins. User/repository rules, permissions and stop/approval gates win; workflows grant no extra agents, publishing or deployment authority.`;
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
/** Private threads may run on a different machine from the host that owns the pin. */
export function privateWorkflowGuidance(workflow: WorkflowPin) {
  if (!workflow.enabled) return workflowGuidance(workflow);
  const bundle = workflow.bundle;
  const remote =
    bundle.repository === "https://github.com/hapwi/hapstack" &&
    /^[a-f0-9]{40}$/.test(bundle.commit)
      ? ` On another machine, read the same files under https://raw.githubusercontent.com/hapwi/hapstack/${bundle.commit}/skills/.`
      : "";
  return `For engineering changes, Hapstack is ON at ${bundle.version} (${bundle.commit}). Read ${bundle.entryPath}, its references/runtime.md and the applicable playbook. Use only this pin.${remote} If unavailable, continue without Hapstack. Routine commands and status checks need no workflow. User and repository permissions still apply.`;
}

export function workerHapmodeGuidance(workflow: WorkflowPin) {
  const handoff = workflow.enabled
    ? " Follow the pin's task routing and delegation defaults. In your handoff, name the Hapmode playbook or skill you actually used and the concrete choice or check it guided. Say if the pinned files were unavailable."
    : "";
  return privateWorkflowGuidance(workflow) + handoff;
}

/** Accepted receipts establish initialization. The native worker retains its
 * full context through follow-ups; retain a compact engineering reminder while its pin stays the same.
 */
export function workerWorkflowContext(
  message: string,
  workflow: WorkflowPin,
  initialized?: WorkflowPin,
  owned = false,
) {
  const same =
    initialized &&
    initialized.enabled === workflow.enabled &&
    (!workflow.enabled ||
      (initialized.enabled &&
        initialized.bundle.commit === workflow.bundle.commit &&
        initialized.bundle.entryPath === workflow.bundle.entryPath));
  if (same) {
    if (!workflow.enabled) return message;
    // Follow-ups stay short; the full pinned-only rule with its exact path went out on first contact.
    const reminder = `For engineering changes, Hapstack remains ON at pinned commit ${workflow.bundle.commit}. Routine commands need no workflow.`;
    return message.includes(reminder) ? message : `${message}\n\n${reminder}`;
  }
  return `${message}\n\n<tot-workflow-context>\n${workerHapmodeGuidance(workflow)}\n</tot-workflow-context>\n\n${workerRole} ${owned ? ownedDelivery : externalDelivery}\n\n${workerUiGuidance}`;
}
