### Full send

Apply [the runtime grant and limits](../references/runtime.md#full-send-and-full-stop) before starting. Follow [ship](../../ship/SKILL.md) for authorized delivery. Adapted from tstack's `full-send` and `full-stop` (see CREDITS).

**Steps.**

1. **Finish the change.** Make the smallest change that meets the request. Fix the case that happened, not every case that could. If you are on the default branch, create a branch first.
2. **Prove it.** Get proof for every change in the diff. See **Proof**.
3. **Get a review.** Respect limits on review. Use **interrogate** only when delegation is authorized and available. Disclose missing independence. Fix real findings, then prove each fix.
4. **File the PR** per [Opening a PR](opening-a-pr.md), including a changelog entry if the change qualifies. Check the current base first. Preserve published history unless explicitly authorized to rewrite it. Add one line to the description that says how you proved the change.
5. **Babysit** per [Babysit](babysit.md) in `drive` mode. Fix real findings and CI failures. Prove each fix before you push it.
6. **Merge** with the ship skill when the merge gate passes. Ship owns the version, the changelog, the merge, and cleanup. `full stop` skips this step and reports merge-ready.
7. **Report** the PR link, the merge commit (or merge-ready state), your proof, and each decision you made for the user.

For pending checks, reviews or queues follow the [runtime watch lifecycle](../references/runtime.md#forge-and-pr-lifecycle). Suspend on a confirmed host watch and resume on its wakeup. If monitoring cannot continue, report the pending state.

**Proof.** Proof is evidence you observed in this session: command output, a reproduction, a screenshot. Use the most direct proof the change allows.

- Reproduce the original failure, apply the fix, and watch the same reproduction pass.
- Run required checks and the smallest additional verification allowed for the change.
- Where permitted, add one focused test that fails without the fix, when the behavior has none and the repository has a test setup.
- For UI and runtime behavior, use authorized app or device checks. Respect project approval requirements before running or capturing anything. Green mocked tests do not prove the user experience. Use `control-ui` or `control-cli`. Attach screenshots only when authorized.

If you cannot prove a change, you do not have full confidence. Ask.

**Merge gate.** All of these hold on the latest head:

- Your proof covers every change in the diff.
- Required checks are green.
- Review bots have finished, and each finding is fixed or dismissed with a written reason.
- No human review still requests changes.
- The branch is up to date with the default branch, and the forge reports it mergeable.

Merge with the method the repository uses, through branch protection as configured. Never use `--admin` or another bypass. If the repository uses a merge queue or auto-merge, verify actual delivery after the queue completes. Honor required human reviews and unresolved holds.

**Asking the user.** A question in a normal message goes unseen, and the thread looks finished. Ask with the host's question tool so the thread shows it is waiting. Put the PR link, the blocker, and the options with your recommendation first in the question itself. Ask only when:

- You cannot prove the change.
- The merge gate cannot pass and you cannot fix that yourself.
- The next step is outside the grant: deleting data, touching production, changing things outside the repository, closing a PR, or force-pushing another branch.
- The goal is ambiguous in a way that changes the result.
- Another PR makes this one obsolete.

Decide everything else with sensible defaults and list those decisions in the report. If no question tool exists, or it returns no answer, leave the PR open and unmerged and start the final message with the question.

**Reply:** the PR link, the merge commit or merge-ready state, the proof, the review result, and every decision made for the user.
