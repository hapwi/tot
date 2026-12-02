import test from "node:test";
import assert from "node:assert/strict";
import { splitWorkerTitle, workerFiles, workerResultPreview, workerUpdate } from "../web/src/lib/chat/worker-update.ts";

const id = `tot-fact:${"a".repeat(40)}`;
const text =
  "**Sol's update** · Run completed · Tot: Tot test thread\n\n> This test thread is ready.\n\n_Reported by the worker._";

test("only server fact identities with the generated report format become compact cards", () => {
  assert.equal(workerUpdate("ordinary-message", text), null);
  assert.equal(workerUpdate(id, "A regular reply"), null);
  assert.deepEqual(workerUpdate(id, text), {
    title: "Tot: Tot test thread",
    failed: false,
    unreported: false,
    summary: "This test thread is ready.",
    result: "This test thread is ready.",
    body: "> This test thread is ready.",
  });
});

test("a worker that explicitly reports a blocker does not display successful completion", () => {
  assert.equal(workerUpdate(id, text.replace("This test thread is ready.", "Blocked before implementation. The source is missing."))?.blocked, true);
  assert.equal(workerUpdate(id, text.replace("This test thread is ready.", "Fixed the issue that blocked implementation."))?.blocked, undefined);
});

test("a completed worker's short change summary is visible without expanding its evidence", () => {
  const update = workerUpdate(
    id,
    text.replace(
      "This test thread is ready.",
      "Kept **Bookings** and **Recent bookings** on the same drawer.\n>\n> Checks and repository details remain in the report.",
    ),
  )!;
  assert.equal(update.summary, "Kept Bookings and Recent bookings on the same drawer.");
  assert.match(update.body, /Checks and repository details/);
  assert.equal(update.failed, false);
});

test("the final answer leads while internal handoff text stays in technical evidence", () => {
  const update = workerUpdate(
    id,
    text.replace(
      "\n\n_Reported",
      "\n\n**Handoff**\n> Unified the four booking drawers.\n- Checks: focused checks passed\n\n_Reported",
    ),
  )!;
  assert.equal(update.summary, "This test thread is ready.");
  assert.equal(update.result, "This test thread is ready.");
  assert.doesNotMatch(update.result, /Handoff|Unified the four|focused checks/);
  assert.match(update.body, /focused checks passed/);
});

test("collapsed worker results omit checkout, branch and base while details retain the exact evidence", () => {
  for (const evidence of [
    "Apps and Browser implemented, uncommitted, in /home/hapwi/.t3/worktrees/tot/feat-settings on feat/settings, base 8ec47097.",
    "Apps and Browser implemented on feat/settings, base HEAD 8ec47097.",
    "Apps and Browser implemented. Checkout: /Users/example/worktree. Branch: feature/settings. Base: 8ec47097.",
  ]) {
    const update = workerUpdate(id, text.replace("This test thread is ready.", evidence))!;
    assert.match(update.summary!, /^Apps and Browser implemented/);
    assert.doesNotMatch(
      update.summary!,
      /\/home|\/Users|feat\/|feature\/|8ec47097|checkout|branch|base HEAD/i,
    );
    assert.ok(update.body.includes(evidence));
  }
  const normal = "Updated the base styles. PR https://github.com/example/app/pull/1 is ready.";
  assert.equal(
    workerUpdate(id, text.replace("This test thread is ready.", normal))!.summary,
    normal,
  );
});

test("failed reports, handoffs and truncation limitations survive compact presentation", () => {
  const update = workerUpdate(
    id,
    text
      .replace("Run completed", "Run failed")
      .replace("\n\n_Reported", "\n\n**Handoff**\n- Unfinished: review\n\n_Reported")
      .replace("worker._", "worker. Report truncated._"),
  );
  assert.equal(update?.failed, true);
  assert.match(update!.body, /Unfinished: review/);
  assert.match(update!.body, /Report truncated/);
  assert.match(update!.result, /Report truncated/);
  assert.doesNotMatch(update!.body, /Reported by the worker/);
});

test("generated file reports drop packaging while retaining useful captions and PR links", () => {
  const files = [{ name: "handoff.md", sizeBytes: 7000 }];
  const text =
    "**Proof** · Nicolette: Payments\n\nLocal payment check results\n\n- handoff.md (7 KB)\n\nPull request: https://github.com/example/app/pull/1";
  assert.equal(
    workerFiles(`tot-proof:${"b".repeat(40)}`, text, files),
    "Local payment check results\n\nPull request: https://github.com/example/app/pull/1",
  );
  assert.deepEqual(
    files,
    [{ name: "handoff.md", sizeBytes: 7000 }],
    "the actual attachment remains accessible",
  );
  assert.equal(workerFiles("ordinary-message", text, files), null);
  assert.equal(workerFiles(`tot-proof:${"b".repeat(40)}`, "A requested document", files), null);
  assert.equal(workerFiles(`tot-proof:${"b".repeat(40)}`, text, []), null);
});

test("worker titles split into project and task without losing either", () => {
  assert.deepEqual(splitWorkerTitle("Tot: Fix delayed message sending"), {
    project: "Tot",
    task: "Fix delayed message sending",
  });
  assert.deepEqual(splitWorkerTitle("Nicolette: Payments: retry"), {
    project: "Nicolette",
    task: "Payments: retry",
  });
  assert.deepEqual(splitWorkerTitle("Worker result"), { project: null, task: "Worker result" });
  assert.deepEqual(splitWorkerTitle("Fixed: "), { project: null, task: "Fixed:" });
});

test("a report that is only a handoff shows its text without the section heading", () => {
  const update = workerUpdate(
    id,
    text.replace(
      "This test thread is ready.",
      "**Handoff**\n> Implemented locally. Drafts now stage before upload.",
    ),
  )!;
  assert.equal(update.summary, "Implemented locally. Drafts now stage before upload.");
  assert.doesNotMatch(update.result, /^\*\*Handoff\*\*/);
});

test("a completed run that only announced its next step is shown as unreported", () => {
  const update = workerUpdate(
    id,
    text.replace("This test thread is ready.", "I’ll trace the indicator from the UI back"),
  )!;
  assert.equal(update.unreported, true);
  assert.equal(workerUpdate(id, text)!.unreported, false);
});

test("older worker excerpts keep their limitation without exposing character counters", () => {
  for (const notes of [
    "Showing the first 1500 of 1874 saved characters.",
    "Showing the first 1500 of 40000 saved characters. The saved copy stops at 40000 characters. The worker thread holds the rest.",
  ]) {
    const saved = text.replace("worker._", `worker. ${notes}_`);
    const result = workerUpdate(id, saved)!;
    assert.doesNotMatch(result.result + result.body, /Showing the first|saved characters|40000/);
    assert.match(result.result, /This saved report is incomplete/);
    assert.equal(workerUpdate("ordinary-message", saved), null);
  }
});


test("a long worker report shows the result first and keeps repository details on demand", () => {
  const lead = "The Polls page is now centred. I checked it on desktop and mobile.";
  const handoff = "The fix is committed locally on pre-release as ed5c231. Nothing was pushed or deployed.";
  const detail = "**What changed**\n\n" + "The shared admin layout centres the title and page. ".repeat(8);
  const report = workerUpdate(
    id,
    text.replace("This test thread is ready.", `${lead} ${handoff}\n\n${detail}`),
  )!;
  assert.equal(workerResultPreview(report), lead);
  assert.ok(report.result.includes(handoff));
  assert.ok(report.result.includes(detail.trimEnd()));
  assert.equal(workerResultPreview(workerUpdate(id, text)!), null);
});

test("collapsed prose keeps a short preview link clickable and leaves rich results visible", () => {
  const lead = "Open the [dev preview](https://example.com/polls).";
  const longReport = "Technical notes about the project. ".repeat(12);
  const report = workerUpdate(id, text.replace("This test thread is ready.", lead + "\n\n" + longReport))!;
  assert.equal(workerResultPreview(report), lead);
  assert.equal(workerResultPreview({ ...report, result: report.result + '\n\n```tot-result\n{}\n```' }), null);
});

test("short successful results put command and revision details in the disclosure", () => {
  const report = workerUpdate(id, text.replace("This test thread is ready.", "The logo now appears.\n\nChecks: icon fixture passed."))!;
  assert.equal(workerResultPreview(report), "The logo now appears.");
  assert.match(report.result, /fixture passed/);
  assert.equal(workerResultPreview({ ...report, blocked: true }), null);
});
