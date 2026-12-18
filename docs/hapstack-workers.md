# Hapstack in project workers

When enabled, Tot’s worker gateway pins the bundled or app-managed Hapstack version to the accepted task. Native implementation handoffs identify the accepted version and commit and direct the worker to read Hapstack through `tot_skills`. That pin takes precedence over versions, commits and paths copied into a task brief. A bundled version is a fallback, not proof of the active host pin. Project `.agent-workflow/hapstack.md` takes precedence over operator defaults. Missing configuration retains documented defaults.

Accepted follow-ups keep the same pin and include a compact engineering reminder. Workers are asked to name the Hapmode playbook or skill they used and the decision or check it guided in their handoff. Desktop Settings distinguishes the connected host’s active bundle from the last recorded worker pin. Neither the Settings badge nor the worker’s brief proves which files the worker read. Ordinary conversation and status need no workflow. Turning Hapstack off sends the OFF policy on the next relevant dispatch.

Tot gives cohesive work to one owner and splits only work that can be verified independently. Related corrections and missing evidence return to that worker while it can still continue. Workers follow the applicable delegation rules. For UI work, the brief carries the user's design references, requested removals and exact copy. Workers reuse the project's components, cut redundant copy and check the changed screen at relevant sizes when possible.

Tot puts the requested action first and adds only the context, constraints and checks the worker needs. For example, “Keep the current layout. Remove the subtitle under ‘Calendar’ on desktop and mobile. Check that the booking button still fits on a narrow screen.” Subsequent instructions contain the change alone. Handoffs lead with the outcome, evidence and any remaining work. This applies OpenAI's goal-and-constraints approach for reasoning models and Anthropic's guidance on direct instructions, relevant context and examples. [OpenAI reasoning best practices](https://developers.openai.com/api/docs/guides/reasoning-best-practices) and [Claude prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices).

Native apps, plugins and web tools remain provider capabilities. Workers should discover and prefer those available capabilities before recreating them or requesting browser login. Repository rules, user scope, checks and action-specific permissions take precedence over workflow recipes. Native Tot workers retain authorized delivery behavior; external workers retain their existing handoff boundaries.

Focused integration checks cover initial dispatch, retained pins after reconstruction, changed pins, OFF behavior and native launch/send contracts. They do not establish that every provider successfully authenticated to every service.

## Catch Up

`catchup` (or `/catch-up`) invokes the locally bundled skill to assess a named existing thread or PR using the Catch Up skill from Hapstack 0.9.0. A recap stays read-only. The worker checks whether to continue or drop and hands back evidence; Tot coordinates any separately approved changes through the existing tools. If the pin lacks the skill, a PR belongs to other work, or a required step has not been confirmed, Tot reports the gap and does not settle the thread. Installed updates apply to new work without replacing accepted pins.

## Local skill catalogue

Desktop hosts ship the complete Hapstack skill catalogue in Tot’s own bundle. Use `/skill:NAME`, `$hapstack:NAME`, or `use skill NAME` to explicitly select any bundled skill. The model uses `tot_skills` to search metadata, invoke the pinned local `SKILL.md`, and read supporting files as needed. Tot does not install anything in personal or project skill folders. Paired iPhone clients use their connected host’s catalogue.

Release checks update the local catalogue independently of running a skill. The app can use its bundled release offline, prefers a newer verified cached release, and does not alias an older request to a different version. A missing original version is reported rather than downloaded mid-invocation.

## Engineering references

The read-only T3 reference at [`c82e1ba515c88922306a92a42c5ff1b0f686205f`](https://github.com/pingdotgg/t3code/tree/c82e1ba515c88922306a92a42c5ff1b0f686205f) separates shared Codex configuration from auth overlays and preserves Claude configuration without changing HOME/keychain identity. Those distinctions support using existing provider tools rather than introducing another runtime.
