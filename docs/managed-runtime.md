# Set up Tot's coordinator session

Tot owns its coordinator provider session in the existing Node service. It reuses a focused MIT-licensed adaptation of T3's provider transport, public event contracts and runtime-policy mapping. It does not require a second ordinary T3 conversation or send a repeated memory/queue wrapper as the user's message. Normal T3 remains the separate project-worker environment.

This development implementation stays under 0.4.0 Unreleased. Source availability, installation, provider readiness, acknowledged migration and user acceptance are separate stages. Keep the existing coordinator until the migration gates below are satisfied. The earlier separate unmodified T3 server is foundation only and its ordinary-thread activation path is disabled. Its data and existing owned process are preserved.

## Configure an existing provider

The current local adapter supports the pinned existing Linux x64 Codex CLI 0.163.0 executable recorded in `src/provider/codex-pin.json`. Tot verifies its digest before execution and never installs or updates provider CLIs. It resolves an existing mise Codex shim through `mise which codex`, then saves the concrete versioned executable path. An incompatible executable or unsupported provider remains unavailable. The Mac application is a remote client of the existing Linux Tot HTTPS service and does not run this adapter locally.

After the complete development batch is installed, open Settings, Connection and choose **Use installed Codex CLI**. This resolves the installed native executable and the normal user CLI profile. An alternative legitimate user profile can be configured on Linux through the supported Tot API command:

```sh
npm run runtime -- configure '{"executable":"/absolute/path/to/codex","home":"/absolute/path/to/user-cli-profile"}'
npm run runtime -- catalog
```

Do not point Tot at T3 auth overlays or copy provider credentials. Discovery uses the provider's own account and model APIs. If the profile is not authenticated, **Sign in with Codex** starts its supported device-code flow. Complete the sign-in privately, then refresh coordinator models. No secrets belong in chat or command-line arguments.

Use **Use T3's configured Codex profile** after pairing the normal worker read connection to read the selected instance's public executable, user home, launch arguments and custom-model settings. Tot resolves the executable to the pinned native binary and uses that legitimate CLI home directly. It never reads T3's private database or borrows a shadow-home login. An auth overlay or environment override needs explicit profile reconciliation; its presence does not establish a login failure. Public settings do not prove that T3 has no process-level launch overrides.

The catalog follows T3: built-in suggestions plus configured custom slugs and names, explicit custom capabilities or the first built-in's fallback capabilities. It does not expand custom aliases. Standard/`default` is independent of additional paid speed tiers. Capabilities record their source; they do not prove entitlement or native acceptance. Use **Keep saved exact model and options** to retain the existing exact choice in the selected CLI profile. No choice changes automatically.

The normal worker grant remains the access ceiling. Tot sends the exact model, effort and tier and checks the native session acknowledgement before user input. Provider rejection remains an error, without a model fallback or automatic retry. A raw discovery omission alone calls for checking configured inventory, not a new login or a substitute model.

## Keep instructions and messages separate

Tot installs its compact versioned identity and authority policy through supported developer instructions. It preserves provider base policy. Actual user text and native attachment references enter as genuine user input. Scoped tools retrieve bounded relevant history, facts, preferences, projects and accepted work. A full memory, queue, project catalog or workflow bundle is not pasted into every turn.

Full user-visible history and accepted work remain in Tot's existing data directory. Native provider session and turn IDs are stored in a separate Tot-provider source namespace. They never masquerade as normal-T3 environment/thread/run references. Resume uses supported native session/history interfaces. Lost acceptance remains uncertain until exact identity can be reconciled; Tot does not blindly resend.

Settings, Companion contains **Bot name**. The default personal name is Tot. The same stored value is used by connected clients and the model's Tot Bot identity. Names are bounded single-line data, distinct from the user's name and project names. The Tot product brand and historical IDs remain unchanged. A rename refreshes developer instructions at the next idle turn boundary and changes the instruction hash. It never interrupts a live turn or replays the full conversation.

## Pair worker events separately

Coordinator assistant messages and public tool/task activity come directly from the provider transport into Tot's durable journal and existing SSE projection. Private reasoning, injected prompts, raw protocol logs and provider credentials are excluded from that projection.

Normal-worker streaming needs a separate environment grant. Existing `mcp-client` OAuth sessions cannot authenticate T3 WebSocket RPC. Create a pairing credential in normal T3 with only `orchestration:read`. The supported local CLI provides `t3 auth pairing create --scope orchestration:read --label 'Tot worker events'`; resolve the normal environment deliberately and do not use the old dedicated server's base directory. Enter the credential privately in Tot's **Worker event connection** control. Do not paste it into chat. Tot exchanges it for an exact read-only session, verifies the worker environment, obtains a short-lived WebSocket ticket and subscribes to exact accepted worker threads.

Worker event cursors are durable and scoped by environment and thread. Snapshot recovery does not treat a bounded window as full history. Unknown events advance the cursor without exposing unknown payloads. Worker updates wake the coordinator through supported native tool-output input with empty user input. They are never fabricated user messages. Stops, pending decisions and uncertain acceptance remain gates. Existing MCP launch/steer authority and its ceiling remain separate and unchanged.

## Acknowledge the source before cutover

The setup controls prepare a durable handoff only after exact provider/catalog readiness and separate worker-stream authorization. Preparation establishes an empty native provider session and records its actual model, options, permission policy and instruction hash acknowledgement. It holds unsent inputs without changing their IDs and creates no synthetic user turn. The old coordinator remains in control until the acknowledged cutover.

Codex may leave an empty thread without a persisted rollout until a genuine turn arrives. After its exact native resume rejection, Tot may replace only that empty native setup when its durable input ledger proves that nothing was dispatched. The logical Tot session and epoch remain unchanged, and the prior empty native identity is retained for audit. Any dispatched input, pending decision or uncertain creation blocks this recovery.

The exact existing source owner acknowledges the recorded epoch while its current run can still be verified. That owner can call the app's supported interface on Linux:

```sh
npm run runtime -- acknowledge '{"epoch":"EXACT_EPOCH","workId":"EXACT_CURRENT_WORK_ID","coordinatorRunId":"EXACT_CURRENT_SOURCE_RUN_ID"}'
```

Acknowledgement is not activation. The source must then finish its turn and accepted children. **Continue acknowledged handoff** rechecks source identities, accepted run/message cursors, pending permissions/questions/stops and uncertain sends. Tot resumes the same prepared native session, verifies the effective model/policy and persists app-validated activation readiness. It rechecks source quiescence before an atomic ownership switch. A model's free-form acknowledgement alone is insufficient.

Original T3 references, goals, stopped work, queue records and approval evidence remain stored. Closed historical sources are not reopened. Unfinished historical outcomes remain open until separately assessed. New project work uses validated Tot routing against the normal worker catalog. These routes validate their own operations; they do not claim to intercept arbitrary shell commands or unrelated clients.

An unactivated handoff can be cancelled. **Pause at rollback boundary** requires an idle provider, verified terminal provider-owned work and no unresolved stops or delivery. It records a new rollback epoch and pauses intake without reviving the superseded ordinary-thread architecture. Original references and accepted cursors remain available. Resume from that paused state uses **Resume acknowledged session**, with the exact rollback epoch, target hash, unchanged catalog readiness and rechecked source quiescence. It records a new epoch and never replays accepted input. Native child-agent activity is unsupported in the coordinator and holds the session unverified rather than assuming those children ended.

## Installation and acceptance

The Linux installer preserves the single Tot service, instance, database, photos, profiles and normal-worker configuration. It no longer provisions an ordinary T3 coordinator-thread service as a prerequisite. Existing native windows and the old dedicated service are not stopped by the source update.

For the current batch, final packaging, installation, actual Tot app restart/relaunch and test-ready activation wait until the harness/name contribution and the separately owned recent-project/Changelog changes are all integrated. Final delivery must use the existing exact-commit private development packaging flow, including the Mac artifact manifest/checksums. A next-launch installation alone does not establish that the running app was updated. Application acceptance belongs to the user.
