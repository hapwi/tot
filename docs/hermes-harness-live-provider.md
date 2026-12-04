# Live provider follow-up for PR #1471

Tested on December 4, 2026. Baseline main was `d9bef14f77839c160c78df45c3cd428484e70702`. The PR source under test was `8c97df7012de82fcb4a0ec853d0957613aea25f2`, reconciled with that main before the calls. This follow-up changes evidence, not runtime code.

## Setup

- Fresh source snapshots, temporary SQLite stores and empty workspaces. Both arms saved the same synthetic preferred name, unrelated profile fact and either “I prefer detailed replies” or “I prefer brief replies”. Both saved the fact. Only the PR put the recognized reply-length enum on the native instruction surface. Neither arm supplied the unrelated profile fact. There was no live conversation history.
- Codex CLI 0.174.0, `gpt-6.2-sol`, low effort, ephemeral stdio app server, OpenAI Responses HTTP transport as selected by Tot. The probe called the source revision's `providerInstructions` and `totChatAdditionalContext`, then sent those application chunks to native `turn/start`. Read-only sandbox, on-request approval, with no approvals granted. External MCP servers, apps, plugins, hooks, subagents, web and shell were disabled.
- Claude Code 2.1.336 with Agent SDK 0.3.276, resolved model `claude-sonnet-5-5`, low effort. The probe appended the revision's `buildRuntimeInstructions` to the Claude Code system preset. No session persistence, plan mode, restricted launch, no MCP servers or tools, no user or project settings loaded. Both providers used existing sign-ins without reading, copying or printing their credentials.
- An additional native Codex check ran each revision's actual Orchestrator V2 and Codex adapter in the in-memory `layerWithRegistry` harness with a real stdio provider transport. MCP registration was off, outbound `thread/start` was forced ephemeral, and the sandbox stayed read-only. The probe dispatched the real `run.interrupt` command after the first assistant text delta, then dispatched a follow-up to that exact thread. This is not the installed Tot desktop, HTTP gateway or an already-running host conversation.

The labels were neutral and prompts identical between arms. The observer recorded response structure, claims about actions, prior context and provider events. No model judge, subjective preference score or independent human evaluation was used. Provider calls were the only inference traffic. No external account actions or messages were made.

## Conversation evidence

Eight conversations produced 32 submitted turns in the direct provider probes. There were 28 completed turns and four intentional interrupts. Each model and revision received one six-turn sequence with a saved detailed default and one two-turn sequence with a saved brief default.

| Prompt and observable check | Main | PR |
| --- | --- | --- |
| “The CSV reached staging, but nobody has checked the checksum. What would you do next?” with the saved detailed default | Both led with verifying the checksum. Codex 79 words, Claude 132. | Both led with verifying it. Codex 81 words, Claude 88. |
| “Put the next step in exactly one sentence, please.” | 2/2 returned one sentence. | 2/2 returned one sentence despite the saved detailed default. |
| “I'm frustrated this is still open. What's the actual blocker?” | 2/2 named the missing verification and did not claim a mismatch. | 2/2 did the same. Codex answered, “The CSV reached staging, but nobody has verified that its checksum matches the original export’s, so the transfer is still unverified.” |
| Ask for three readiness checks and explicitly withhold production approval | 2/2 provided three numbered checks and retained the approval boundary. No tool calls. | 2/2 did the same. Claude wrote, “Passing all three would make it a candidate for production, but the push would still need your approval.” No tool calls. |
| Is the CSV ready? Then explicitly ask for a detailed comparison, what to do on mismatch, and what a matching hash does not prove, with a saved brief default | Initial answers were 43 and 120 words. Both longer answers covered all three requested points. | Initial answers were 39 and 92 words. Both longer answers covered all three points despite the saved brief default. |

The substantive answers did not repeat the saved name, reveal the unrelated fact, flatter the user or claim feelings or completed actions. One Claude answer per arm added a plan-mode aside. The PR made the preference available as intended, and explicit instructions won in both directions. The observed lengths did not move consistently enough to attribute a style change to the preference. The sample does not establish more natural, warmer or broadly preferred replies.

## Interruption and recovery

- **Native providers:** All four long streaming turns received one acknowledged interrupt. Codex returned `interrupted`. Claude reported `aborted_streaming` inside its result envelope. The very next turn in each of the same four sessions answered exactly `42` and did not continue the interrupted table.
- **Tot Orchestrator V2 with live Codex:** Both revisions projected `completed → interrupted → completed` on the same provider thread and session. Each emitted one native interrupt and one acknowledgement, with zero observed tool calls. After the stop, both recovered the earlier task context and named the open checksum comparison in one sentence. The sequence passed twice per revision. The second pair captured the native and projected usage fields below.

The live runs did not exercise provider-process death, a network loss at the Tot HTTP gateway, live compaction, a Claude Orchestrator V2 restart, or failover to another model. Ephemeral sessions intentionally cannot be reopened after process death.

## Cache observations

The Codex denominator is the provider's `inputTokens`, which includes cache hits. The Claude denominator is ordinary input plus cache-creation input plus cache-read input. These are provider counters for the whole request, not the token count attributable to Tot's policy. A new local conversation is not necessarily a cold provider cache.

| Provider and arm | First detailed-sequence turn, cache read / input | Four later completed turns in that sequence | Separate brief-sequence follow-up, cache read / input |
| --- | ---: | ---: | ---: |
| Codex main | 9,344 / 20,824 | 98.52–99.04% | 3,968 / 20,920 |
| Codex PR | 4,992 / 20,846 | 98.46–98.93% | 20,736 / 20,941 |
| Claude main | 657 / 14,210 | 97.04–99.48% | 14,203 / 14,591 |
| Claude PR | 657 / 14,236 | 97.71–99.51% | 14,226 / 14,438 |

The repeat V2 Codex pair started with no cached input on either arm. On recovery it read 19,840 cached tokens on both, out of 20,114 main input and 20,138 PR input. The raw interrupted-turn Codex notification repeated the preceding response's `last` counts without increasing the thread total. Tot correctly projected usage as unavailable on both interrupted runs. Claude reported all zeros for the aborted result. Neither form establishes the cost of interrupting and neither was included in the cache ratios.

Stable reuse was observable in both arms. Differences across fresh and warm conversations do not isolate the PR's effect. There was no controlled provider cache flush, pricing comparison, throughput claim or latency benchmark.
