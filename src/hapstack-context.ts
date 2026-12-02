import type { HapstackBundle, WorkflowPin } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  localGitHandoffGuidance,
  workerUiGuidance,
} from "../backend/packages/shared/src/totProjectGuidance.ts";

const root = fileURLToPath(new URL("../vendor/hapstack/", import.meta.url));
const workerRole =
  "Worker handoff\nYou are Tot’s project worker. Tot is the user’s project lead. Own the change and check it. Reuse the checkout, findings and decisions that still apply. Delegate only when the user requests it or an allowed workflow calls for it. Isolate concurrent writers and own integration. Write back in plain language. Say what changed, how you checked it and what still needs doing. Respect user stops, approval gates and read-only scope.";
export { workerUiGuidance };
const externalDelivery =
  "Tot owns delivery. Do not commit, push, release, settle threads or clean up worktrees.";
const ownedDelivery =
  `Keep the assigned branch. Perform only authorized delivery and report its evidence. Leave worktree cleanup to Tot. ${localGitHandoffGuidance}`;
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
  return `For engineering changes, Hapstack is ON at ${bundle.version} (${bundle.commit}). Start with Hap Mode at ${bundle.entryPath} and its references/runtime.md, choose the smallest applicable playbook, and apply its actual checks or decisions. Use only this pin.${remote} If unavailable, continue without Hapstack and say so in the handoff. Routine commands and status checks need no workflow. User and repository permissions still apply.`;
}

export function readPinnedWorkflow(workflow: WorkflowPin, path: unknown = "hap-mode/SKILL.md") {
  if (!workflow.enabled) throw new Error("Hapstack is off for this request.");
  if (typeof path !== "string" || !/^(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+\.md$/.test(path))
    throw new Error("Choose a Markdown document relative to the pinned skills folder.");
  const {root, entryPath} = workflow.bundle;
  const folder = root ? join(root, "skills") :
    isAbsolute(entryPath) && entryPath.endsWith(join("skills", "hap-mode", "SKILL.md"))
      ? dirname(dirname(entryPath)) : null;
  if (!folder) throw new Error("The pinned Hapstack bundle has no local folder.");
  const skills = realpathSync(folder);
  const file = resolve(skills, path);
  const stat = lstatSync(file);
  if (!file.startsWith(skills + sep) || realpathSync(file) !== file ||
      !stat.isFile() || stat.size > 256 * 1024)
    throw new Error("Choose a document inside the pinned Hapstack skills folder.");
  return readFileSync(file, "utf8");
}

export function workerHapmodeGuidance(workflow: WorkflowPin) {
  const handoff = workflow.enabled
    ? " If the local path is unavailable, use tot_shared_work action workflow with path hap-mode/SKILL.md, then hap-mode/references/runtime.md and the named playbook relative to skills/. Follow the pin's task routing and delegation defaults. In your handoff, name the Hapmode playbook or skill you actually used and the concrete choice or check it guided. Say if the pinned files were unavailable."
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
    const localHandoff = owned
      ? "If this changes code, hand off the verified scoped local commit or the exact reason it must stay uncommitted. Preserve unrelated files and existing approval gates."
      : null;
    // Follow-ups stay short; the full pinned-only rule with its exact path went out on first contact.
    const reminder = workflow.enabled
      ? `For engineering changes, Hapstack remains ON at pinned commit ${workflow.bundle.commit}. Routine commands need no workflow.`
      : null;
    return [reminder, localHandoff].reduce(
      (text, line) => (!line || text.includes(line) ? text : `${text}\n\n${line}`),
      message,
    );
  }
  return `${message}\n\n<tot-workflow-context>\n${workerHapmodeGuidance(workflow)}\n</tot-workflow-context>\n\n${workerRole} ${owned ? ownedDelivery : externalDelivery}\n\n${workerUiGuidance}`;
}
