# Tot Chat and normal T3 Code

Tot 0.4.0-alpha.1 is Unreleased under the [alpha release policy](release-policy.md). Tot Chat is a pinned fork of the actual T3 backend. Its chat domain, configured provider catalog, native sessions and streaming power the existing Tot UI. Normal T3 Code owns projects and coding workers through a separate MCP connection. Losing that project connection disables project tools, not ordinary chat, saved history or local attachments.

The same Linux Tot service and data serve web, phone and desktop clients over the existing private HTTPS/Tailscale address. Remote clients do not connect to the backend's loopback port or start another conversation database. The Mac client remains a remote client. Settings → Connections shows the Linux host and private address, paired client access and host-only invitation/revocation controls. Direct private HTTPS access uses that same host; separately hosted web clients reuse the existing one-use connection-file pairing flow.

## Build and provision

`vendor/tot-chat/SOURCE.json` pins the upstream commit and archive checksum; patches and MIT attribution remain alongside it. `npm run chat:build` verifies the archive, applies the small fork patch and bundles the T3 server with frozen upstream dependencies, without lifecycle scripts, tests or provider upgrades. `out/tot-chat-artifact.json` identifies the exact Tot commit, upstream commit, patch and executable digests. Installation requires a clean matching source artifact. T3's declared CLI externals and their existing frozen dependency closure are copied without registry resolution or lifecycle scripts, including installed native dependencies. Tot copies it into its own content-addressed runtime directory and verifies every regular file and internal dependency link before starting; future builds do not overwrite the running runtime.

On the Linux host, stop Tot at a verified idle boundary before using the offline app setup command:

```sh
npm run chat -- setup
npm run chat -- status
npm run chat -- prepare
```

Setup installs `tot-chat.service` under the user's systemd directory, binds only `127.0.0.1:4319`, and uses Tot's own `chat/backend-data` and `chat/workspace`. It creates authorization through the owned backend's supported pairing CLI and OAuth exchange. Those grants never authenticate normal T3. It preserves normal T3, its data, providers and logins, and the superseded headless foundation service. Existing custom units block replacement.

The explicitly authorized executable, user CLI home, launch arguments and custom models are configured through Tot Chat's public provider settings. No credentials, private T3 database or shadow auth overlays are copied. T3 itself merges built-in and explicitly configured custom models, supplies capability fallbacks and normalizes Standard/default separately from optional additional tiers. Catalog suggestions are not authentication or entitlement proof. Exact native provider acknowledgements/errors remain authoritative; preparing a T3 conversation does not prove a model turn was accepted.

Settings → Model and the composer read Tot Chat's own catalog. Project pickers, files, changes, browsers and workers still read normal T3's authorized environment. Source identity includes the backend namespace and exact environment/thread/run. References never route by a global environment replacement.

## Conversation and instructions

Genuine user text is `message.dispatch.text`, unchanged by Tot. A compact, bounded developer identity is separate from it; provider base policy is preserved. Scoped tools retrieve relevant older history, preferences or project facts only when needed. No full memory/queue wrapper is fetched or pasted into every message. Worker activity enters as actual T3 background notifications rather than fake user messages.

Tot retains its existing instance, conversation, goals, accepted work, queue, photos and source records. A migration imports the existing native conversation through T3's supported native-thread reference. No private provider storage is read or rewritten. Old IDs remain immutable and new references use the `tot-t3` namespace. Instructions and the validated personal **Bot name** refresh at a safe turn boundary with a matching version/hash; the default name is Tot and the identity is **Tot Bot**.

Public assistant output, concise activity and task transitions stream into Tot's durable journal and SSE projection. Private reasoning, injected prompts, provider internals and credentials are excluded.

## Source handoff and recovery

Preparation records a new exact epoch, source manifest and target acknowledgement before cutover. A live source can acknowledge only through its source-bound tool after a real user migration request. It must then finish its current turn and children. No synthetic consent message is sent.

When the user has explicitly taken Tot offline and authorized the implementation owner to migrate it, the offline app command can acknowledge that exact idle source:

```sh
npm run chat -- acknowledge-idle '{"epoch":"EXACT_EPOCH","ownerThreadId":"EXACT_IMPLEMENTATION_OWNER","authorization":"user-authorized-offline-source-handoff"}'
npm run chat -- activate '{"epoch":"EXACT_EPOCH"}'
```

This performs a public native `thread/read`, checks its exact last accepted terminal input, pending decisions, uncertain sends, stops, and accepted children. It records an app-owned shutdown acknowledgement rather than pretending a historical model run consented. Activation revalidates the exact source cursor, guidance hash, retained normal-T3 sources/children, target selection and decision-free state. Offline activation does not dispatch queued inputs until the app is resumed. Uncertain target creation is retained for reconciliation, never retried as a new thread.

Cancellation preserves the original conversation before activation. A post-activation pause requires an idle decision-free boundary and retains histories, cursors and rollback evidence; it never automatically revives an obsolete backend or stopped work.

## Project events and authentication

Normal-worker event streaming needs its own supported read-only pairing grant, separate from MCP. Enter that credential privately in Settings → Connection, never in chat. Existing valid grants are reused. Accepted worker events are subscribed by exact environment/thread/run with durable cursors; unknown or stale events do not authorize work. Provider login, if genuinely required, stays in the provider's supported private flow. Do not diagnose raw model-list omissions as login failures or choose a substitute model.

Builds and installation establish artifact identity only. Actual migration, running service/native relaunch and user acceptance are separate evidence. New private feature-branch development artifacts use the current package candidate, 0.4.0-alpha.1; existing artifacts keep their original versions. No versioned release is authorized by this policy change.

## Updating an installed Tot Chat backend

After building an exact clean development commit, stop Tot intake at an idle boundary and run `npm run chat -- update`. This updates only the owned Tot Chat service. It verifies the existing environment and thread, terminal runs and native children, confirmed stops, blocking decisions and uncertain sends before changing the unit. T3's non-blocking message questions remain saved; the update does not answer them. Restart Tot and its native client after installing the matching frontend/desktop build. The normal T3 Code service and provider login are not changed.

Tot's Codex coordinator uses read-only local execution with shell and native children disabled. Project work is routed through MCP to the regular T3 Code workers under their existing access grants. The model/profile selection and worker access ceiling are not silently remapped. Native acceptance of the next genuine turn remains separate from build and installation checks.
