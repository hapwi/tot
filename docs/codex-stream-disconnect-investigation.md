# Codex stream disconnect investigation

## Finding

The reported `responseStreamDisconnected` / `transport_error` / broken pipe is a Codex provider response-stream failure. Retained Tot provider protocol logs on November 5, 2026 record incoming Codex `error` notifications with `willRetry: true`, progressing from attempt 2/5 to 5/5 within the same native turn. The browser displays those notifications. This evidence does not establish why the remote connection closed or prove an update caused it.

Tot and the local T3 reference use the same Codex app-server launch-argument path. Both leave provider transport retries to Codex. Tot's separate browser reconnect and input receipts must not resend an accepted message to recover a provider stream.

## Reproduction

Run against an installed Codex binary, with Node 24 or later:

```sh
TOT_CODEX_TEST_BINARY=/path/to/codex node scripts/verify-codex-stream-transport.mjs
```

The script creates a temporary provider home and loopback Responses fixture. It uses no real account, authentication file, remote model request, existing conversation or running service. The fixture closes WebSocket upgrades and serves a completed HTTP event stream. It then restarts Codex with an HTTP-only provider alias and attempts to resume the saved native thread. It asserts rejection without a new model request and without a duplicate turn. All fixture state is removed after the run.

Measured with Codex 0.166.0:

```text
BEFORE {"upgrades":7,"requests":1,"retries":4}
RESTART {"rejected":"modelProviderMismatch","newRequests":0,"turns":1}
```

This synthesizes the transport failure mechanism. It does not reproduce the user's remote network or packaged update sequence.

## Rejected fix and remaining work

An HTTP-only provider alias avoids WebSocket retries in the same live process. That is insufficient. After a provider-process restart, Codex rejects resuming a saved thread under the alias with `modelProviderMismatch`. Supplying both `modelProvider` and `config.model_provider` on resume does not bypass the saved provider identity check. The proposed alias implementation was removed.

Codex's built-in OpenAI provider does not accept general transport overrides, and the old WebSocket feature flags are removed. Current upstream source describes that restriction in [provider configuration merging](https://github.com/openai/codex/blob/main/codex-rs/model-provider-info/src/lib.rs). Its [model client](https://github.com/openai/codex/blob/main/codex-rs/core/src/client.rs) owns WebSocket fallback state.

A safe production fix still needs a supported transport override that preserves the saved provider identity, or an upstream Codex transport repair. Do not rewrite rollout metadata, fork/replay the conversation, automatically retry the user send, or activate a replacement runtime to bypass this constraint. Live authenticated acceptance after an installed update remains unverified. This PR supplies evidence and a regression probe, not a production fix.
