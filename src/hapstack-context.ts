import type { HapstackBundle, WorkflowPin } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { ownerRequestId } from "./request-owner.ts";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  localGitHandoffGuidance,
  workerCompletionGuidance,
  projectSubagentGuidance,
  workerUiGuidance,
} from "../backend/packages/shared/src/totProjectGuidance.ts";

const root = fileURLToPath(new URL("../vendor/hapstack/", import.meta.url));
const workerRole = (owned: boolean) =>
  `Worker handoff\nYou are Tot’s project worker. Tot is the user’s project lead. Own the change and check it. Reuse the checkout, findings and decisions that still apply. ${owned ? projectSubagentGuidance : "Delegate only when the user requests it or an allowed workflow calls for it."} Isolate concurrent writers and own integration. Write back in plain language. Say what changed, how you checked it and what still needs doing. Respect user stops, approval gates and read-only scope. ` +
  workerCompletionGuidance;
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
function catchUpGuidance(workflow: WorkflowPin) {
  try {
    readPinnedWorkflow(workflow, "catch-up/SKILL.md");
    readPinnedWorkflow(workflow, "leaving-pr-comments/SKILL.md");
  } catch {
    return "";
  }
  return " For an explicit /catch-up on identified existing work, read Catch Up from this pin and start with a read-only assessment. Ordinary recaps do not authorize changes. Keep external actions and settlement behind the existing owner, access and approval checks.";
}

export function workflowGuidance(workflow: WorkflowPin) {
  if (!workflow.enabled)
    return "Hapstack is OFF. Do not invoke or inject optional Hapstack workflows. Preserve normal tools and user/repository rules.";
  const bundle = workflow.bundle;
  return `Hapstack is ON for engineering work. Use Tot's ${bundle.source} bundle, version ${bundle.version}, exact commit ${bundle.commit}. Entry: ${bundle.entryPath}. Read that entry and its references/runtime.md automatically, then the applicable playbook. Ordinary chat/status needs no workflow. Use only this pin, never local copies; retain active task pins. User/repository rules, permissions and stop/approval gates win; workflows grant no extra agents, publishing or deployment authority.${catchUpGuidance(workflow)}`;
}
export function requestWorkflow(
  store: Store,
  workId: string,
  fallback?: (ownerId: string) => HapstackBundle | undefined,
): WorkflowPin {
  if (store.get("preferences", {})?.hapstack === false) return { enabled: false };
  // Follow only Tot's recorded request ownership, never the newest input or a model-supplied ID.
  const ownerId = ownerRequestId(store, workId);
  const recorded = store.get(`work-hapstack-state:${ownerId}`);
  if (recorded) return recorded;
  const effective = effectiveWorkflow(store);
  const bundle =
    store.get(`work-hapstack:${ownerId}`) ??
    fallback?.(ownerId) ??
    (effective.enabled ? effective.bundle : bundled);
  const result: WorkflowPin = { enabled: true, bundle };
  store.set(`work-hapstack-state:${ownerId}`, result);
  store.set(`work-hapstack:${ownerId}`, result.bundle);
  return result;
}
/** Private threads may run on a different machine from the host that owns the pin. */
export function privateWorkflowGuidance(workflow: WorkflowPin) {
  if (!workflow.enabled) return workflowGuidance(workflow);
  const bundle = workflow.bundle;
  return `For engineering changes, Hapstack is ON at ${bundle.version} (${bundle.commit}). Start with Hap Mode at ${bundle.entryPath} and its references/runtime.md, choose the smallest applicable playbook, and apply its actual checks or decisions. Use only this pin. Use tot_skills for its local files when available. If neither is available, say so and continue without Hapstack; do not fetch skill text from the web. Routine commands and status checks need no workflow. User and repository permissions still apply.${catchUpGuidance(workflow)}`;
}

export function localBundleMatchesPin(bundle: HapstackBundle) {
  if (bundle.source !== "bundled") return true;
  try {
    const pinnedRoot = bundle.root ?? dirname(dirname(dirname(bundle.entryPath)));
    const source = JSON.parse(readFileSync(join(pinnedRoot, "SOURCE.json"), "utf8"));
    return source.commit === bundle.commit && source.version === bundle.version;
  } catch {
    return false;
  }
}

export function readPinnedWorkflow(workflow: WorkflowPin, path: unknown = "hap-mode/SKILL.md") {
  if (!workflow.enabled) throw new Error("Hapstack is off for this request.");
  if (!localBundleMatchesPin(workflow.bundle)) throw new Error("The original bundled Hapstack revision is no longer installed.");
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
    ? " Follow the pin's task routing and the worker handoff's delegation policy. In your handoff, name the Hapmode playbook or skill you actually used and the concrete choice or check it guided. Say if the pinned files were unavailable."
    : "";
  return privateWorkflowGuidance(workflow) + handoff;
}

/** Identity of the workflow instructions already accepted by this worker. */
export function workerWorkflowVersion(workflow: WorkflowPin) {
  return workflow.enabled ? JSON.stringify([workflow.bundle.commit, workflow.bundle.entryPath]) : "off";
}

export function workerWorkflowContext(
  message: string,
  workflow: WorkflowPin,
  initialized?: WorkflowPin,
  owned = false,
) {
  if (initialized && workerWorkflowVersion(initialized) === workerWorkflowVersion(workflow))
    return message;
  return `${message}\n\n<tot-workflow-context>\n${workerHapmodeGuidance(workflow)}\n</tot-workflow-context>\n\n${workerRole(owned)} ${owned ? ownedDelivery : externalDelivery}\n\n${workerUiGuidance}`;
}
