# Coordinator tool use

Replays small fake conversations against Tot's real coordinator instructions and tool catalog, and checks how a model uses them. Each `bad` case reproduces a mistake Tot made in real use. Tool calls get canned results from the case, so nothing runs on your machine and no project is touched.

The model sees Tot's production context: `providerInstructions` for the bundled backend, the `tot_*` coordinator tools, `tot_requests`, and the routed project and delegation tools (`worker_t3_*`, `delegate_task`) with their pinned descriptions. Worker events use the same "Internal work update" text the coordinator receives.

## Run

```sh
cd evals && npm install            # once; the eval's dependencies stay out of the app
node coordinator/run.ts --context  # instruction and tool sizes, no key
node coordinator/run.ts --dry-run --case thanks-needs-no-tools   # one request body, no key
node coordinator/run.ts --case mixed-questions-get-answers --samples 1
node coordinator/run.ts --samples 2 --out runs/baseline
```

- Credentials come from `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or an `ant auth login` profile.
- Flags: `--case <ids>`, `--samples <n>` (default 2), `--model` (default `claude-opus-5-5`), `--effort` (default `medium`), `--max-steps` (default 8), `--out <dir>` (writes `results.jsonl`).
- Every run that calls a model costs money. The instructions and tools are cached after the first request of a run, so each later case pays mainly for its own messages. Check the cost of one case with `--samples 1` before a full run.
- The process exits non-zero when any case fails a sample.

## Add a case

Cases are JSON lines in `cases/`. `checks.ts` (`EvalCase`) documents every field.

- `kind`: `bad` reproduces a mistake, `guard` protects correct behavior, `control` is ordinary work.
- `experience`: the real mistake or behavior, in one sentence.
- `messages`: prior turns ending with the message Tot answers. `mocks`: canned results by tool name.
- `expect`: `calls`, `callsOneOf`, `callsMustNot`, `maxCalls`, `maxCallsPerTool`, `argsMust`, `textMust`, `textMustNot`.

`test/coordinator-eval.test.ts` checks every case without a key, including that each tool a case names exists in the catalog. Run a new `bad` case on the text before your fix, where it should fail, and after, where it should pass.

## Where Tot's text lives

- `src/provider/instructions.ts`: coordinator instructions and the optional guides.
- `src/provider/coordinator.ts`: `tot_*` tool descriptions and schemas.
- `src/chat/requests.ts`: `tot_requests`.
- `vendor/tot-chat/patches/`: the bundled backend's tool descriptions and schemas.
