import { Store } from "../src/store.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { providerInstructions } from "../src/provider/instructions.ts";

test("Tot Chat instructions with saved follow-through stay within the native session bound", (t) => {
  const settings = {
    "coordinator-backend": "tot-t3",
    preferences: {
      customInstructions: "Prefer Bun.",
      detailedReplies: true,
      progressUpdates: false,
      nickname: "A rather long personal Tot nickname",
    },
    "ordered-work": {
      version: 9,
      items: [
        {
          id: "first-task-with-a-long-id",
          title: "Finish the web and PWA toast and banner corrections first",
          gate: "continue",
          completion: "outcome",
          request: "x",
          finishCriteria: "x",
        },
        {
          id: "second-task-with-a-long-id",
          title: "Ship the next Tot version after user testing passes",
          gate: "check",
          completion: "shipment",
          request: "x",
          finishCriteria: "x",
        },
      ],
    },
  };
  const directory = mkdtempSync(join(tmpdir(), "tot-instruction-bound-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [key, value] of Object.entries(settings)) store.set(key, value);
  const policy = providerInstructions(store);
  const { text } = policy;
  assert.match(text, /If search\/fetch is blocked or misses requested facts, open the source with tot_browser_open and inspect the rendered page in this turn/);
  const guidance = [text, ...Object.values(policy.guides)].join("\n");
  assert.match(text, /Reuse stable facts and sources/);
  // Native Tot Chat receives these rules once, from the backend status, voice and handoff blocks.
  const backendOwned = [
    /Use tot_thread_findings if prior findings fell out of context/,
    /Quick lookups need no preamble; announce only longer work/,
    /Claim started only after tool acceptance/,
    /html_preview then html_render themed HTML in this turn/,
  ];
  for (const rule of backendOwned) assert.doesNotMatch(text, rule);
  store.set("coordinator-backend", "legacy-t3");
  const legacy = providerInstructions(store).text;
  for (const rule of backendOwned) assert.match(legacy, rule);
  store.set("coordinator-backend", "tot-t3");
  assert.match(text, /After dispatch, report only a meaningful change or failure/);
  assert.doesNotMatch(text, /Dispatch first, reply once|Reply once per turn, after tools/);
  assert.match(text, /Do not inventory workers or page the global plan just to reply/);
  assert.match(
    policy.guides.delivery,
    /Tot automatically closes its recorded project worktrees after verified merge/,
  );
  assert.match(text, /For cleanup and post-merge closeout, use the delivery guide/);
  assert.match(text, /A follow-up question does not revoke earlier scope/);
  assert.match(text, /Merged or settled threads are history/);
  assert.match(text, /A provider replacement retains the unfinished task through feedbackIds/);
  assert.doesNotMatch(text, /Ordered work v9/);
  assert.match(guidance, /Routine completed delivery is done/);
  assert.match(guidance, /hand an authorized project ship or release to that project's bot with tot_act_as/);
  assert.match(policy.guides.workers, /For new work in a registered project, use tot_act_as/);
  assert.match(policy.guides.workers, /Keep an explicitly authorized merge with the owning worker/);
  assert.match(policy.guides.workers, /Ask only when merge authority is missing/);
  assert.match(policy.guides.workers, /automatic deployment to its established environment and audience/);
  assert.doesNotMatch(policy.guides.workers, /Merge grants no release, deployment/);
  assert.doesNotMatch(policy.guides.workers, /before requesting a merge decision/);
  assert.match(text, /Workers implement and run focused checks/);
  assert.match(text, /Keep project execution in this Tot host, never in a separate coding app/);
  assert.match(
    text,
    /Tot coordinates delivery under the user's exact authority, repository policy and existing approval gates/,
  );
  assert.match(guidance, /Preserve permissions, stops and dependencies/);
  assert.match(text, /Project actions stay in their bound project thread/);
  assert.doesNotMatch(text, /commits and shipping happen in those regular T3 workers/);
  assert.match(guidance, /Keep unknown targets Unreleased/);
  assert.doesNotMatch(text, /Do you want me to queue this for Claude/);
  assert.ok(Buffer.byteLength(text) <= 12000, `${Buffer.byteLength(text)} bytes`);
});

test("coordinator instructions make ownership, parallel work, proof and timers defaults without tool rituals", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-instruction-defaults-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("coordinator-backend", "tot-t3");
  const policy = providerInstructions(store);
  assert.match(policy.text, /tot_project_board action delivery/);
  assert.match(policy.text, /Tot carries the verified request for a single named or selected project/);
  assert.equal(policy.version, 79);
  assert.match(policy.text, /Use tot_terminal directly with projectId/);
  assert.match(policy.text, /Own the result even when a worker does the work/);
  assert.match(policy.text, /Report verified outcomes in your own words, without routing receipts/);
  assert.match(policy.text, /Text first, except weather cards/);
  assert.doesNotMatch(policy.text, /Use native cards for structured answers unless asked for text/);
  assert.match(policy.guides.browser, /one strong focal point/);
  assert.match(policy.guides.format, /Presentation choice\. Text first\./);
  assert.match(policy.guides.format, /weather card for sourced current conditions and forecasts, including a quick temperature check/);
  assert.match(policy.guides.format, /one label, optional meaningful artwork, and the value only/);
  assert.match(policy.text, /Ask the owning project bot via tot_act_as action send for single-project status.*fresh read-only check once per request/);
  assert.match(policy.text, /Label unverified updates as last known/);
  assert.match(policy.text, /When repeated requests reveal one recurring job/);
  assert.match(policy.text, /reuse their private threads through tot_act_as read\/send/);
  assert.match(policy.text, /respect declines, and wait for opt-in before setup/);
  const { text } = policy;
  assert.match(text, /If search\/fetch is blocked or misses requested facts, open the source with tot_browser_open and inspect the rendered page in this turn/);
  const guidance = [text, ...Object.values(policy.guides)].join("\n");
  for (const expected of [
    /Tools act for the current request/,
    /Accepted project workers and private children retain their original request/,
    /omit internal bookkeeping and unrelated finished work/,
    /Dispatch independent work before investigating/,
    /Answer quick follow-ups directly while accepted children continue/,
    /New messages never cancel unrelated work/,
    /Each independent request has its own canonical task and owner/,
    /Coordinated parallel tracks use focused ordinary threads/,
    /Independent writers can start immediately in separate worktrees from committed source/,
    /Queue only the dependent work, record its prerequisite/,
    /one integration owner for that checkout/,
    /readOnly true: they run in the project checkout beside every writer, need no worktree and never wait/,
    /tot_work lists each request's exact owner threads with their checkout/,
    /Project workers follow repository rules\. A Tot project thread for authorized work is not an optional coding-session helper/,
    /tot_attach_proof/,
    /Use native attachments and controls for engineering results, never HTML\/custom cards/,
    /tot_result link-pr links one PR to the request that owns the work, including PRs you opened/,
    /confers no ownership or merge\/shipping authority/,
    /tot_wake without threadId\/runId creates a one-off timer/,
    /Holds\/stops never auto-resume/,
    /Ordinary chat needs one reply, no tools or commentary/,
    /Don't turn acknowledgment into work/,
    /Answer directly and resolve ambiguity from nearby context/,
    /For mixed requests, answer what is known and perform every authorized part. Routed project results arrive privately.*give one concise answer/,
    /keep current, in-progress and verified apart/,
    /Use no-change for routine progress, not for answers to user questions/,
    /answer any question it settles, then say what is done/,
    /Continue authorized next steps; offer new scope or approval-gated work/,
    /New messages steer/,
    /Continue authorized next steps/,
    /Status questions preserve holds/,
    /Start requested work now/,
    /Typed worker reports \(progress, needs-input, handoff-ready\) grant no approval/,
    /Tot’s native engine confirms completion/,
    /Never fetch history or kind=current as a turn-start ritual/,
    /readable prose/,
    /Synthesize what changed/,
    /mode async and stable clientRequestId/,
    /For authorized host\/SSH checks, use delegate_task mode async with a shell-capable child; no project needed/,
    /Use tot_act_as for project work and shell requests/,
    /Continue the same bot after tot_message_tot/,
    /The project bot assigns terminal work to a project worker/,
    /Reuse known SSH aliases or have the child inspect host SSH config; never invent credentials or change access/,
    /background work stays pending across later messages/,
    /one user-facing assistant/,
    /Do not invent specialist profiles for ordinary work/,
    /Omit target to inherit this thread's provider, model, options and mode/,
    /pass target only for an explicit user request/,
    /Rate limits and roles never switch provider or model/,
    /Named facts need evidence or an explicit unconfirmed status/,
    /cannot prove absence/,
    /A failed read never replays a successful action/,
  ])
    assert.match(guidance, expected);
  // Each default is stated once.
  for (const once of [
    /tot_result link-pr links/g,
    /tot_attach_proof/g,
    /needs-input/g,
  ])
    assert.equal(guidance.match(once)?.length, 1, String(once));
  assert.match(policy.guides.workers ?? "", /tot_usage limit\/reset snapshots/);
  assert.match(policy.guides.workers, /Give one worker the cohesive outcome/);
  assert.match(
    policy.guides.workers,
    /Preserve the user's design references, requested removals and exact copy/,
  );
  assert.match(policy.guides.workers, /steer the same usable owner with the specific gap/);
  assert.match(policy.guides.browser, /Use the user's reference and conversation theme/);
});

test("the default chat prompt fits the 7500-byte budget with bundled and installed worker skills", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-instruction-budget-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("coordinator-backend", "tot-t3");
  const policy = providerInstructions(store);
  assert.ok(policy.workflow.enabled);
  assert.match(policy.text, /Match checks to risk.*Keep required checks and acceptance criteria/);
  assert.match(policy.guides.workers, /Project verification.*exercise the affected behavior through its real entry point/);
  assert.ok(Buffer.byteLength(policy.text) <= 7500, `${Buffer.byteLength(policy.text)} bytes`);
  store.set("hapstack-effective", {
    ...policy.workflow.bundle,
    source: "app-managed",
    entryPath: `/home/runner/.local/share/tot/hapstack/versions/${"a".repeat(40)}/skills/hap-mode/SKILL.md`,
  });
  const installed = providerInstructions(store);
  assert.ok(installed.workflow.enabled);
  assert.ok(installed.text.includes(installed.workflow.bundle.commit));
  assert.ok(installed.text.includes(installed.workflow.bundle.entryPath));
  assert.ok(installed.guides.workers.includes(installed.workflow.bundle.entryPath));
  const installedText = installed.text;
  assert.ok(
    Buffer.byteLength(installedText) <= 7500,
    `${Buffer.byteLength(installedText)} bytes with an installed workflow path`,
  );
});

test("changing personal settings or worker pins preserves the shared instruction prefix", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-instruction-prefix-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("coordinator-backend", "tot-t3");
  const original = providerInstructions(store);
  const boundary = original.text.indexOf(" Guide map ");
  assert.ok(boundary > 0);
  const shared = original.text.slice(0, boundary);
  assert.match(shared, /New messages steer/);
  assert.match(shared, /approval ceilings/);
  assert.doesNotMatch(shared, /inspect host SSH config|verified remote branches/);
  assert.match(original.guides.workers, /inspect host SSH config/);
  assert.match(original.guides.delivery, /verified remote branches/);

  store.set("preferences", {
    nickname: "Milo",
    detailedReplies: true,
    progressUpdates: false,
    customInstructions: "Prefer Bun.",
  });
  const personal = providerInstructions(store);
  assert.ok(personal.text.startsWith(shared));
  assert.notEqual(personal.hash, original.hash);
  assert.match(
    personal.text.slice(boundary),
    /"Milo".*Add useful details.*Keep routine progress quiet.*Read kind=preferences/,
  );
  assert.ok(original.workflow.enabled);
  store.set("hapstack-effective", {
    ...original.workflow.bundle,
    source: "app-managed",
    entryPath: "/opt/tot/hapstack/SKILL.md",
  });
  const installed = providerInstructions(store);
  assert.ok(installed.text.startsWith(shared));
  assert.notEqual(installed.hash, personal.hash);
  assert.ok(installed.text.slice(boundary).includes("/opt/tot/hapstack/SKILL.md"));
});
