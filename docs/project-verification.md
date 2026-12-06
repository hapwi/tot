# Project verification

Tot keeps project evidence separate from personal memory and from the receipts that prove a check ran. Use `tot_project_evidence` with the exact project in Main Tot. A project bot is already bound to its project. A new worker brief includes at most one matching feature and two matching corrections, capped at 1,800 UTF-8 bytes. The worker still verifies the facts against its assigned checkout.

Map features that people actually refer to. Use the entry point they use, the transitions that matter to the change, and a source or driver path. Update the entry when a verified change alters the path or behavior. Record a concrete correction under a stable key with an excerpt from the current user's instruction. The same source counts once even when Main Tot relays it to the project bot. A reminder, duplicate send or status question is not a new correction. Even a recurring correction does not require a new test. Reuse an existing check, remove a consequential failure structurally, or add a focused behavior check if it closes a gap. Record the repository path and expected behavior once the check exists. Keep subjective feedback as judgment and explain what still needs a person's decision.

Match the check to what could go wrong, not to the number of changed lines. For a reversible heading typo with no required command, inspecting the diff can be enough. If a prepared brief needs a check contract, record why no executable check applies. If a held request can start without approval, exercise the actual transition in an isolated fixture and verify that it stays held. Keep exact user-requested checks and required repository gates in either case. Skip routine broad runs, assertions that repeat existing coverage, and tests that only repeat implementation logic or a type guarantee.

## Examples from Tot

| Feature and entry | Behavior to exercise | Existing fixture |
| --- | --- | --- |
| **Retained follow-ups.** Steer accepted work in Main Tot. | A failed dispatch leaves the follow-up pending. It clears only after the exact worker accepts. An unchanged unfinished check does not trigger another turn. | [Request retention](../test/chat-request-retention.test.ts) |
| **Held work.** Set a check-before-start hold, then focus the request. | A changed hold invalidates an already selected request before another tool can act. Status questions do not release the hold. | [Request retention](../test/chat-request-retention.test.ts) |
| **Check recovery.** Reconcile a worker handoff using native command items. | The earlier failed Bash result cannot replace the later passing Zsh result for the same exact command. The repaired receipt still meets the original named check requirement. | [Task checks](../test/task-checks.test.ts) |

A passing command does not prove every behavior in its feature. In a handoff, name the case, expected and observed result, and what was not exercised. Use an isolated fixture for an authority or persistence boundary. For a rendered change, inspect the affected screen or interaction on an authorized development or QA target. Fix a recoverable failure in the same authorized assignment. Do not use verification to bypass a stop, approval, device decision or product choice.

## Where worker updates go

The project bot can receive a dispatch roster of up to 12 eligible workers in its project. This roster is reference data for the lead, not part of a worker's initial task. A worker's progress and notes are recorded at its owning project bot without starting a model run. A report or coordination message can queue a lead turn. A completion also goes to the exact parent. The project-bot completion text can contain up to six reports from that parent-run cohort, up to 2,000 characters of result per report, with further details available on demand. A worker that owns its own child can receive that child's result, which is different from receiving a sibling's result.

The signed gateway fixture rejects a direct sibling send before any native call and forwards one explicit lead instruction to one target. The native delivery fixtures exercise parent-only progress, completion cohorts, and selected follow-ups. Shared-checkout status can appear in the UI without becoming model input. Keep intentional handoffs about shared files or QA resources scoped to the affected worker. No broadcast behavior was changed.

## Sources and scope

[Lauren Tan's conference talk](https://www.youtube.com/watch?v=O_zcc6Xl12g), the [organizer's source frames and write-up](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine), and a [third-party timestamped transcript](https://www.usetranscribe.io/yt/O_zcc6Xl12g/code-quality-improvement) informed the design. The organizer and transcript describe turning recurring feedback into checks or structural fixes, running the affected surface, and using feature maps as a common vocabulary. YouTube's page did not expose an official transcript to the reader used here.

T3 Tot Checker's read-only comparison at `9d4413a926` showed a useful distinction. Its `evals/test-signal` pairs real or synthetic bad cases with clean controls and grades which examples the model flagged. Tot borrows the example-and-control approach in isolated behavior fixtures. It does not import the model grader, add a provider call, or grant automated merge authority. Saved notes do not prove that a live model follows the guidance.
