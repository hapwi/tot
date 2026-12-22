# Main project history

Base commit `d99be6122` asked the owning bot for every single-project update. Main could already inspect an accepted worker by work, thread and run ID. It also had activity summaries. The new Main-only tool lists registered native work across projects and pages the selected thread without asking a bot to run. Explicit messages, actions, unresolved gaps and live verification still use the project bot.

## Evidence and limits

The fixture in [project-threads.test.ts](../test/project-threads.test.ts) calls both production handlers with in-memory transport and the same 37-message worker. The old call uses `tot_worker_activity` with thread scope and recent history. The new call uses `tot_project_threads` with the exact worker ID. Both returned identical text for the newest six messages. The new default avoids 14 older messages. Fetching all history takes additional pages.

| Latest update | Accepted worker reader | Main project reader |
| --- | ---: | ---: |
| History calls | 2 | 1 |
| Inventory snapshots | 0 | 1 |
| Serialized response bytes | 8,773 | 2,307 |
| Response tokens, o200k_base | 1,984 | 564 |
| Median handler time, ms | 0.050 | 0.056 |
| 95th percentile, ms | 0.125 | 0.084 |

Node 26.15.1, 20 warmups and 200 timed reads per handler including JSON serialization, with 1,000 other workers preceding the target. The median increased by about 6 microseconds in this run. These timings exclude transport, the cost of producing a real inventory, provider time and any bot turn. They cannot establish a live speedup. Discovery, if needed, costs an additional inventory read. Token counts exclude prompts, provider framing and tools. The new schema itself encodes to 172 tokens. The default Main prompt fell from 7,545 to 7,305 bytes and the repeated status instruction was removed from user turns. Billing and whole-turn savings depend on the provider and question.

The tests reconstruct every message in a bot conversation, a worker, a nested worker and another project's archived thread. They also reassemble an 11,200-character message. Search matches project, title, branch and IDs, without scanning message bodies. A miss ends discovery for that input. A new input resets the budget. Exact reads and explicit history cursors remain available. Private thinking, hidden coordination, removed projects and other hosts are outside this reader. A historical statement alone cannot verify a deployment.

## Reproduce

Run from the PR checkout with dependencies installed. The tokenizer is optional and isolated from the app.

```sh
TOT_THREAD_BENCH=1 node --test test/project-threads.test.ts > /tmp/tot-thread-proof.txt
grep -v '^payloads ' /tmp/tot-thread-proof.txt
uv run --no-project --with tiktoken python - <<'PY'
import json, tiktoken
encoder = tiktoken.get_encoding("o200k_base")
line = next(s for s in open("/tmp/tot-thread-proof.txt") if s.startswith("payloads "))
for label, payload in json.loads(line[9:]).items():
    text = json.dumps(payload, separators=(",", ":"))
    print(label, len(text.encode()), len(encoder.encode(text)))
PY
node --test test/instruction-bound.test.ts
node --test --test-name-pattern 'signed Main reads project history|a project bot call can catch up|a follow-up question during a server restart' test/tot-native-orchestration.test.ts
(cd backend/apps/server && pnpm test src/totConversationContext.test.ts src/orchestration-v2/ProjectionStore.test.ts -t 'dates Main requests|pages long mixed worker histories|worker progress skips private|project conversation shows accepted')
```
