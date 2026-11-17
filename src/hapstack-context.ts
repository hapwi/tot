import type { HapstackBundle, WorkflowPin } from "./shared/settings.ts";
import type { Store } from "./store.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = fileURLToPath(new URL("../vendor/hapstack/", import.meta.url));
export const workerHandoffInstructions =
  "Worker handoff\nComplete the requested scope, then give Tot a concise result: what you found or changed, relevant checks, blockers and remaining work. A read-only request stays read-only; do not implement or run checks it does not require. For source changes, include the checkout, branch, base HEAD and changed files or diff when available; for non-Git folders, report the folder and changed files. Local work requires no Git repository, commits, remote or GitHub account. Inspect actual files, including untracked source; an empty Git tree does not mean an empty project. If an isolated checkout lacks expected source, inspect the registered project folder and report the mismatch to Tot before changing workspaces. Do not initialize Git, create a remote, publish or fabricate missing existing app code to satisfy a tooling assumption. Ask for source only after checking the authorized local folder and available project context. Save an exact-run handoff with check results. Report the exact executed command for each required check, with its native command item ID when available; Tot independently checks exit status. Missing native evidence stays a blocker. When search/fetch cannot read a public source, try its normal page with the available managed browser before declaring it unavailable; inspect the actual result and preserve access gates. Close browser tabs you created when their work is done, retaining their URL so you can reopen them when needed. Use the native close tool (tot_browser_close with tabId in Tot); release claimed user tabs instead. Keep pages needed for active work, pending approval or an explicit leave-open request. Save useful decisions and open risks in that handoff. Review or completion requires an executed passing check and no failed checks, unless the saved task contract exempts checks with a reason. A saved report alone does not establish review eligibility. Do not commit, push, create or merge PRs, update/restart apps, release, settle threads or clean up local/remote branches or worktrees. Tot owns those delivery actions under user authority. Preserve held work, active writers, pending input, permissions, stops and actual dependencies.";
export const ownedWorkerHandoffInstructions = workerHandoffInstructions.replace(
  "Do not commit, push, create or merge PRs, update/restart apps, release, settle threads or clean up local/remote branches or worktrees. Tot owns those delivery actions under user authority.",
  "Perform authorized project delivery in this bound thread when the user's request or repository policy authorizes it. Explicit approvals, deployment targets and task constraints remain binding. An implementation request grants no release, external messaging or destructive cleanup authority. Include exact PR, commit and delivery evidence for Tot to verify. Keep the registered worktree branch; do not rename it or switch to another branch. Tot automatically closes completed, merged worktrees and their local/remote branches after verifying ownership and delivery.",
);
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
export function withWorkflowContext(message: string, workflow: WorkflowPin) {
  return `${message}\n\n<tot-workflow-context>\n${workflowGuidance(workflow)}\n</tot-workflow-context>`;
}

/**
 * Workers run under a provider that may also load an installed Hapstack plugin of another version.
 * Tot's pin is the only source: skills are files in the bundle, never same-named installed skills.
 */
export function pinnedBundleRule(bundle: HapstackBundle) {
  const skills = dirname(dirname(bundle.entryPath));
  const upstream =
    bundle.repository === "https://github.com/hapwi/hapstack" &&
    /^[a-f0-9]{40}$/.test(bundle.commit)
      ? ` If this worker runs on another machine and cannot read the app's files, fetch only the needed files from https://raw.githubusercontent.com/hapwi/hapstack/${bundle.commit}/skills/ with their paths relative to skills/. Start with hap-mode/SKILL.md and hap-mode/references/runtime.md, then read the selected playbook and any references it actually needs. These are read-only workflow files. Do not install anything or use a branch or version tag.`
      : "";
  return `Use only Tot's pinned Hapstack ${bundle.version}: every skill, playbook or principle it names is a file under ${skills} (skills/<name>/SKILL.md); read those files directly.${upstream} Never invoke an installed Hapstack plugin or skill (such as hapstack:* entries in your skill list) or any other local copy, even when the name matches; it can be a different version. If the pinned files cannot be read here, say so and continue without Hapstack rather than using another copy.`;
}

export function privateWorkflowGuidance(workflow: WorkflowPin) {
  return [workflowGuidance(workflow), workflow.enabled ? pinnedBundleRule(workflow.bundle) : ""]
    .filter(Boolean)
    .join("\n");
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
  const policy = owned ? ownedWorkerHandoffInstructions : workerHandoffInstructions;
  const handoff = message.includes(policy) ? "" : `\n\n${policy}`;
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
    const reminder = `For engineering work, Hapstack remains ON at pinned commit ${workflow.bundle.commit}. Apply the relevant hap-mode playbook from Tot's pinned files only, never hapstack:* or local copies, under project/user rules; ordinary chat/status needs no workflow. State the workflow applied, never unperformed steps.`;
    return message.includes(reminder) ? message : `${message}\n\n${reminder}`;
  }
  return (
    withWorkflowContext(message, workflow) +
    handoff +
    (workflow.enabled
      ? `\nFor engineering work apply hap-mode. ${pinnedBundleRule(workflow.bundle)} Read project .agent-workflow/hapstack.md before global configuration; missing files keep documented defaults. Prefer the current provider’s available native tools, apps and plugins before recreating them or falling back to a browser. Name the workflow you actually applied in your progress or result; never claim unperformed steps.`
      : "")
  );
}
