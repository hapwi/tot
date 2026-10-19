# Set up Tot's managed coordinator

Installed Linux Tot owns a separate pinned upstream T3 runtime. Your normal T3 environment continues to own project workers, project files, browser tabs, provider configuration, and execution state. Tot keeps its single existing conversation, memory, goals, and queue.

## Install the runtime

Run the normal Linux desktop installer after preparing the frontend and desktop package. It provisions the managed runtime automatically. To provision it without replacing the desktop shell, run:

```sh
npm run runtime -- install
```

The installer verifies the exact upstream archive and `SHA256SUMS` against `src/runtime-pin.json`. It checks the binary platform, version, and required `serve` flags before installation. It creates `tot-coordinator-t3.service` with a separate base directory under Tot's data directory and a fixed `http://127.0.0.1:4318` listener. It never uses `latest` at startup or changes the normal T3 desktop or its unit. A foreign listener or customized unit blocks installation. The same healthy managed process is reused on subsequent installs.

The current Linux x64 pin is `0.1.1-nightly.20261018.3285`. The Mac remains a remote client of the existing Linux Tot HTTPS address and installs no runtime. One managed coordinator unit per Linux user is currently supported. A second Tot data directory cannot take over that unit.

Keep the complete Tot checkout and Node 24+ available. Runtime and conversation data are separate directories under the existing Tot data directory. No provider is installed, and no normal T3 configuration or credentials are copied. Existing user authentication is reused only through supported provider CLI execution. A provider unavailable in the managed catalog requires its supported setup flow.

## Authorize the new coordinator

In Tot on the Linux host, open **Settings → Connection → Tot coordinator**. Select **Authorize coordinator on Linux**, then open the T3 approval link on that host. Approve the intended runtime ceiling on T3's own screen. The normal worker connection remains unchanged.

The managed server is loopback-only. A Mac cannot open the Linux loopback authorization link as its own address. Perform this setup on Linux, then keep using the existing private Tot HTTPS service from the Mac. No new Tailscale route or public listener is needed.

If T3 requests pairing, use the installed managed executable, not a global normal-T3 command. Find its exact path and base directory with:

```sh
npm run runtime -- status
npm run runtime -- observe
```

Run that executable's supported `pair --base-dir MANAGED_BASE_DIR` command locally and use its new pairing link with **Add environment** in the normal T3 desktop for inspection. Alternatively, use its `auth pairing create --base-dir MANAGED_BASE_DIR` flow for the approval page. These one-time credentials belong in the local pairing flow. Never paste them into chat or copy a normal T3 token. Pairing credentials are separate from Tot's external MCP OAuth grant.

Refresh the coordinator models after approval. Choose an exact provider instance and advertised model from this managed catalog, with an explicitly supported access mode. The main model control applies to the active coordinator after handoff. A saved choice from normal T3 does not imply that the corresponding managed provider is ready. Tot does not replace a provider by a similarly named model or silently reduce access.

The OAuth grant can expire. Reauthorize the affected role through its own control. A failed or expired managed grant preserves normal worker authorization, the conversation, and execution references.

## Hand off the existing conversation

Select **Prepare safe handoff**. Tot journals the transition and holds new requests durably while the old coordinator and accepted workers finish. It does not interrupt, restart, settle, or resume them. Pending decisions and uncertain sends must be reconciled first.

Tot sends the actual setup context to the new coordinator once. It activates the role only after the exact terminal acknowledgement. The handoff is a migration operation, not a test assignment. Existing work IDs, accepted execution identities, stopped work, and original approval evidence stay intact. The old coordinator remains available for inspection.

For supported local operation, use:

```sh
npm run runtime -- catalog managed
npm run runtime -- select '{"providerId":"EXACT_INSTANCE_ID","modelId":"EXACT_MODEL_ID","options":{"EXACT_OPTION_ID":"EXACT_VALUE"},"runtimeMode":"full-access"}'
npm run runtime -- prepare managed
npm run runtime -- continue
```

Replace selection placeholders with the actual catalog IDs and values. Omit `options` when no explicit options are needed. The requested access must fit the real OAuth and provider ceiling. `continue` advances only the saved transition. It does not restart an owner to unblock it. The running Tot service also advances a prepared transition through bounded metadata observations after real work ends. It makes no idle model calls.

An unsent attachment cannot be sent under another environment's upload identity. Tot retains its caption and local file and reports reattachment if its original authorization no longer matches. No uploaded ID is silently remapped.

## Roll back without losing newer work

Before the new handoff starts, use **Cancel pending handoff** or `npm run runtime -- cancel`. This releases held requests back to the unchanged source.

After activation, use **Prepare rollback**, or `npm run runtime -- prepare worker`. The same quiescent handoff and exact acknowledgement apply. Rollback creates a new coordinator source in the retained normal environment. It preserves both environments, accepted messages, and newer history. It never restores an old database snapshot or automatically replays accepted work.

A runtime upgrade is a separate deliberate operation. The current installer refuses replacing a different active pin. Future installation updates must preserve user profiles, conversation storage, worker state, and the managed environment's data directory.

## Check installation identity

`npm run runtime -- observe` checks the owned unit's actual process, executable, base directory, loopback arguments, version, and environment descriptor. `npm run runtime -- status` shows separate role authorization and migration phase without tokens. Neither command starts project work.

Packaging and process checks do not establish application acceptance, provider readiness, or successful cutover. Read the exact development integration record for the current source commit, Linux activation, Mac workflow artifact, performed checks, and any remaining approval gate. Version 0.4.0 remains Unreleased until the user authorizes shipping.
