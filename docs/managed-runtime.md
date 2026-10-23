# Tot Chat and normal T3 Code

The latest published release is [`0.6.0-alpha.12`](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.12). Its verified publication and package checks are recorded in [the changelog](../CHANGELOG.md#060-alpha12---2026-10-23); installed hosts and apps require a separately authorized update.

Releases follow the [alpha release policy](release-policy.md). Installed runtime updates require separate authorization. Tot Chat is a pinned fork of the actual T3 backend. Its chat domain, configured provider catalog, native sessions and streaming power the existing Tot UI. Normal T3 Code owns projects and coding workers through a separate MCP connection. Losing that project connection disables project tools, not ordinary chat, saved history or local attachments.

The same selected Tot host and data serve web, phone and desktop clients over the existing private HTTPS/Tailscale address. Remote clients do not connect to the backend's loopback port or start another conversation database. Either desktop platform can host locally or connect as a remote client; that role is selected explicitly. Settings → Connections shows the Linux host and private address, paired client access and host-only invitation/revocation controls. Direct private HTTPS access uses that same host; separately hosted web clients reuse the existing one-use connection-file pairing flow.

## Build and provision

Choose a supported Linux x64 or Apple Silicon Mac as the Tot host. Installed releases offer this role in onboarding and carry clean Node/backend program files. Linux uses a per-user systemd service; Mac uses owned per-user launch agents. Source-based provisioning still requires Node 24+ and the platform service manager. Install the provider binaries required by your chosen Tot Chat driver on that chosen host. The host service's `PATH`, user home and any configured provider home must resolve those installations. Use the provider's supported private authentication flow on that host. An executable or model list alone does not prove authentication or model access.

The regular T3 MCP connection discovers authorized projects and worker capabilities. A separate `orchestration:read` pairing permits public settings and worker events. Neither grant installs Tot Chat or exports remote provider logins. Tot owns its provider instance settings in its own backend. Regular T3 discovery does not copy or overwrite those settings. Older explicitly authorized execution-profile imports still require a loopback T3 connection whose public environment identity matches the host's environment file. A remote filesystem path, even one also present locally, is never an instruction to use that local path. Unverified connections preserve Tot Chat's existing host provider configuration. The same guard applies to importing an older Codex execution profile.

Configure Tot's provider name, executable, home and launch arguments in Settings → Providers on its host. Its native `server.updateSettings` provider-instance API retains configured custom models and environment variables. Authenticate using that driver's supported flow. Remote provider execution or credential reuse through regular T3 is not supplied by the supported APIs. Settings → Connections explains this host prerequisite without prompting every client to install a provider. A verified same-host connection may reuse the native provider-account directory without copying secrets, while Tot's server authorization remains isolated. Apply a changed account-directory binding only through the guarded runtime update below.

Configure `TOT_PORT` for the host service and `TOT_PUBLIC_ORIGIN` for its exact private HTTPS address. `TOT_T3_PUBLIC_ENDPOINT` permits the chosen regular T3 HTTPS origin; it does not grant access by itself. Keep the loopback listener behind the authorized private network or HTTPS proxy. Do not expose Tot's direct interface to an arbitrary audience or add arbitrary origins. Every client connects to this Tot host, reusing its T3 grant and conversation. Separately hosted clients use scoped device invitations. No client needs provider executables, CLI homes or backend credentials.

Files, Git changes, project favicons, local worker media and checkout-based shipment verification require regular T3's loopback connection on the Tot host. A separately hosted T3's reported paths are unavailable locally, even if the same path exists. Worker orchestration still uses the supported remote T3 API. HTTPS connections are conservatively treated as remote for filesystem access, including an HTTPS proxy back to this host.

`vendor/tot-chat/SOURCE.json` pins the upstream commit and archive checksum; patches and MIT attribution remain alongside it. `npm run chat:build` verifies the archive, applies the small fork patch and bundles the T3 server with frozen upstream dependencies, without lifecycle scripts, tests or provider upgrades. `out/tot-chat-artifact.json` identifies the exact Tot commit, upstream commit, patch and executable digests. Installation requires a clean matching source artifact. T3's declared CLI externals and their existing frozen dependency closure are copied without registry resolution or lifecycle scripts, including installed native dependencies. Tot copies it into its own content-addressed runtime directory and verifies every regular file and internal dependency link before starting; future builds do not overwrite the running runtime.

On the Linux host, stop Tot at a verified idle boundary before using the offline app setup command:

```sh
npm run chat -- setup
npm run chat -- status
npm run chat -- prepare
```

Setup installs `tot-chat.service` under the user's systemd directory, binds only `127.0.0.1:4319`, and uses Tot's own `chat/backend-data` and `chat/workspace`. It creates authorization through the owned backend's supported pairing CLI and OAuth exchange. Those grants never authenticate normal T3. It preserves normal T3, its data, providers and logins, and the superseded headless foundation service. Existing custom units block replacement.

The generated Tot Chat MCP gateway uses `TOT_PORT`, default `4317`. Changing that port on an installed host requires a guarded Tot Chat service update as well as updating Tot's listener and private proxy. It does not change the dedicated Tot Chat backend's loopback port.

The explicitly authorized executable, user CLI home, launch arguments and custom models are configured through Tot Chat's public provider settings. No credentials, private T3 database or shadow auth overlays are copied. T3 itself merges built-in and explicitly configured custom models, supplies capability fallbacks and normalizes Standard/default separately from optional additional tiers. Catalog suggestions are not authentication or entitlement proof. Exact native provider acknowledgements/errors remain authoritative; preparing a T3 conversation does not prove a model turn was accepted.

Settings → Providers and the composer read Tot Chat's own catalog. Project pickers, files, changes, browsers and workers still read normal T3's authorized environment. Source identity includes the backend namespace and exact environment/thread/run. References never route by a global environment replacement.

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

Builds and installation establish artifact identity only. Actual migration, running service/native relaunch and user acceptance are separate evidence. New private feature-branch development artifacts use the current package version, 0.6.0-alpha.14; existing artifacts keep their original versions. No versioned release is authorized by this policy change.

## Updating an installed Tot Chat backend

After building an exact clean development commit, stop Tot intake at an idle boundary and run `npm run chat -- update`. This updates only the owned Tot Chat service. It verifies the existing environment and thread, terminal runs and native children, confirmed stops, blocking decisions and uncertain sends before changing the unit. T3's non-blocking message questions remain saved; the update does not answer them. Restart Tot and its native client after installing the matching frontend/desktop build. The normal T3 Code service and provider login are not changed.

Tot's Codex coordinator uses read-only local execution with shell and native children disabled. Project work is routed through MCP to the regular T3 Code workers under their existing access grants. The model/profile selection and worker access ceiling are not silently remapped. Native acceptance of the next genuine turn remains separate from build and installation checks.

## Organization transfer compatibility

Tot's canonical repository is `hapwi-labs/tot` and remains private. Release API requests, installer downloads and publishing target that repository. The transition release retains `hapwi/tot` as the manifest source identity and advertised release-link namespace because existing Mac clients validate those strings exactly. Manifests also record the canonical repository. Do not create a new repository at `hapwi/tot`: that would remove GitHub's redirect used by older clients and historical links.

Transferring the repository does not move local checkouts, host data, chats, provider credentials or installed app files. The local origin remote should point to `https://github.com/hapwi-labs/tot.git`. Existing host builds may require a host update before direct update downloads work against the new private API; GitHub redirects alone do not establish that compatibility. Alpha.12 has a separate desktop startup packaging defect and needs a corrected desktop replacement to finish its authorized backend update.

Install Blacksmith's GitHub App for the receiving organization, grant access to Tot, confirm the organization's free-usage spending cap, and verify Actions permissions before starting the next release. Repository-level secrets transfer with the repository, but organization integration access must be checked separately.
