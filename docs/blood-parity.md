# Blood host coverage

The desktop runs the Blood host and the same process executes project work.
The tables compare API behavior with the retired implementation. Previous
TypeScript names and line numbers identify historical comparisons. The
original backend is unnecessary for these checks.

## 1. HTTP routes

### Native host compatibility

| Route | Blood behavior |
|-------|----------------|
| `POST /api/steer` | Checks the exact active Tot Chat work and uses the existing dispatch and retry path. |
| `POST /api/agent/stop-handoffs` | Validates up to six direct local delegations together. Interrupt requests remain pending until confirmed. |
| `POST /api/photo/adopt` | Requires a matching browser session and draft owner. Dispatch claims the original upload. |
| `GET /api/cards/sleeper-avatars` | Bounded public league lookup. Duplicate team names are omitted. |
| `GET /api/workbench/result-preview` | Verifies a registered result, accepted worker run, checkout and Markdown file. |
| `GET /api/workbench/thread` | Resolves local worker and conversation targets through the work window. |
| `GET /api/workbench/pull-requests` | Reads registered Source or GitHub origins in pages of 20 using the host CLI. The offset is limited to 9,980. Changes on the forge can shift later pages. |
| `POST /api/workbench/action`, `GET/POST /api/workbench/preview`, `POST /api/workbench/preview/ack` | Uses the same sender, live run and visible window checks as other work area actions. |
| `POST /api/worktree-cleanup/answer` | Answers saved cards with one local owner. Rechecks session, branch, expected commit, worker status and checkout contents. Shared checkouts are kept. |

On Linux, 13 focused Blood workbench tests passed. The compiled host matched 14 workbench responses and the binary image fixture, and denied 11 invalid requests. The workbench list and league tests use offline data. Live forge and league requests remain unverified. Reading saved previews and cleanup offers does not establish that all legacy tools can generate new ones.

### Retired TypeScript interfaces

Use `scripts/tot chat status` for chat status. Older setup routes return an error directing clients to the current settings. They cannot install or select a different runtime.

The retired coordinator used the work routing, progress, reference, owner reconciliation and release receipt/coverage endpoints. These are outside the Rune contract. Rune uses native project threads and reads state snapshots with live invalidations instead of the TypeScript state delta journal. Old clients depending on those endpoints are unsupported.

### Remote environments

`environment_auth.blood` handles OAuth approval through `POST /api/environments/connect` and `GET /auth/environment/callback`. `POST /api/environments/stream` authorizes read-only events separately. Background subscriptions resume from the saved cursor and preserve the exact external environment, thread and run. Results queue after the current reply. Offline tests covered revocation and recovery. Live peers remain unverified. `POST /api/discover` returns discovery data for Tot-owned projects. The retired `POST /api/connect` rejects legacy connections as in the TypeScript host.

### Native conversation sessions

`browser_session.blood` registers POST requests for `/api/chat/bootstrap`, `/api/chat/browser-session` and `/api/chat/input-client`. The host checks device permissions and binds each browser session to the active conversation. Ticket tests cover single use and session replacement. The host issues single-use tickets through `/api/auth/websocket-ticket` for `/ws`. The host serves paginated history, child activity summaries, session-bound images, downloadable files and sandboxed HTML. A Linux loopback fixture verified a 505-message conversation, rejected anonymous asset access and confirmed that a repeated dispatch produced one delivery. Limits updates reflect changes in the host's Codex cache.

The socket resumes from the last sequence the client published to its conversation view. Stale cursors, gaps and backlogs over 512 events or 4 MiB trigger a fresh snapshot. A deferred newest message uses the authenticated history endpoint. The Linux fixture recovered a 1.44 MB Unicode message. Encoded messages over 16 MiB are unsupported. Snapshots and replay support HTML, image status, usage and routine cards. Only display flags survive replay, with details fetched separately. The iPhone still defaults to HTTP pending device verification.

### Workbench simulator

The host routes inventory and operations through `GET` and `POST /api/workbench/simulator`. Screenshots and streams use `GET /api/workbench/simulator/media`. Read access covers inventory and a viewer’s own media. Operations require full control. Up to two live streams can run at once. Clients must reconnect after 10 minutes or 1 GiB, whichever comes first. Each input opens a fresh WebSocket connection.

Set `TOT_SIMULATOR_CONFIG` to the absolute path of a private JSON file containing `port`, `accessToken` and `environmentId` for an authenticated loopback T3 DeviceService. Without configuration, inventory reports the service as disabled. The host checks the environment identity before requesting a ticket. Worker grants are never used for simulator access.

### Desktop browser and document viewers

`desktop_browser.blood` registers POST requests for desktop browser registration and sign-in answers, plus a WebSocket and an NDJSON stream. Provider tools can request a private sign-in card on the requesting desktop. The user signs in directly in that tab. Legacy credential submission remains unsupported.

`workbench_assets.blood` registers Office viewing, reload, version and selection requests, PDF preview grants and manifest-checked viewer assets. The staged host includes the viewer build under `resources/dist`. A dedicated viewer worker converts legacy Office attachments to PDF when LibreOffice is installed. It uses a temporary profile and a 60-second timeout.

### Routes registered through `parity_http.blood`

| Route | Behavior |
|-------|----------|
| `POST /api/projects/clean-storage` | Implemented |
| `POST /api/environments/add` | Implemented |
| `GET /api/tasks` | Implemented |
| `GET /api/tasks/events` | Implemented |
| `GET /api/tasks/review` | Implemented |
| `POST /api/tasks/events` | Implemented |
| `POST /api/tasks/history` | Implemented |
| `GET /api/chat/status` | Implemented |
| `POST /api/agent/resume` | Implemented |
| `GET /api/workflows` | Implemented |
| `GET /api/runtime/status` | Implemented |
| `GET /api/runtime/instructions` | Implemented |
| `POST /api/runtime/install` | Rejects retired setup, matching the TypeScript host |
| `POST /api/runtime/authorize` | Rejects retired setup, matching the TypeScript host |
| `POST /api/runtime/discover` | Rejects retired setup, matching the TypeScript host |
| `POST /api/runtime/selection` | Rejects retired setup, matching the TypeScript host |
| `POST /api/runtime/prepare` | Rejects retired setup, matching the TypeScript host |
| `POST /api/runtime/continue` | Rejects retired setup, matching the TypeScript host |
| `POST /api/runtime/cancel` | Rejects retired setup, matching the TypeScript host |

The host also registers `POST /api/selection`, native push status and registration, focus and Live Activity routes in `main.blood`. See the stream inventory for state and fleet events.

### Additional Blood endpoints

| Route | Blood location | Note |
|-------|---------------|------|
| `GET /api/desktop-updates/{tag}/{asset}` | main.blood:174 | done |
| `GET /api/desktop-updates/{tag}/direct/{asset}` | main.blood:173 | done |
| `GET /api/environments` | main.blood | done |
| `POST /api/environments/discover` | main.blood | done |
| `POST /api/environments/enable` | main.blood | done |
| `GET /api/environments/local` | main.blood | done |
| `POST /api/environments/remove` | main.blood | done |
| `POST /api/worker-permission/answer` | main.blood | done |
| `GET /api/work/{id}` | main.blood | done |

### Shared API contracts

The following routes exist in both hosts. Blood handles them natively via its own modules.

`/api/act-as`, `/api/act-as/delivery`, `/api/act-as/message`, `/api/act-as/photo-message`,
`/api/act-as/picture`, `/api/agent`, `/api/agent/dismiss`, `/api/agent/native-control`,
`/api/agent/stop`, `/api/agents`, `/api/app-connections`, `/api/app-connections/callback`,
`/api/app-connections/connect`, `/api/app-connections/create`, `/api/app-connections/disable`,
`/api/app-connections/disconnect`, `/api/app-connections/grant`, `/api/artifact`,
`/api/chat/activate`, `/api/chat/cancel`, `/api/chat/catalog`, `/api/chat/interrupt`,
`/api/chat/pause`, `/api/chat/prepare`, `/api/chat/request-acknowledgement`, `/api/chat/resume`,
`/api/chat/selection`, `/api/chat/setup`, `/api/coordinator/activity`, `/api/coordinator/answer`,
`/api/coordinator/status`, `/api/desktop-updates`, `/api/device-access`, `/api/fleet`,
`/api/groups`, `/api/hapstack/check`, `/api/host-app-update`, `/api/host-app-update-policy`,
`/api/host-app-update-stage`, `/api/host-links`, `/api/host-links/connect`,
`/api/host-links/remove`, `/api/host-update-boundary`, `/api/in-flight`,
`/api/instruction-history`, `/api/interrupt`, `/api/linked-host-updates`,
`/api/linked-host-update-stage`, `/api/machines`, `/api/machines/invite`,
`/api/machines/network`, `/api/machines/revoke`, `/api/media`, `/api/memory`,
`/api/memory/export`, `/api/memory/fact`, `/api/memory/facts`, `/api/memory/forget`,
`/api/memory/journal/forget`, `/api/message`, `/api/message/context`, `/api/messages`,
`/api/pending-input`, `/api/pending-input/answer`, `/api/persona-chat/message`,
`/api/persona-chat/photo-message`, `/api/persona-chat/read`, `/api/photo`, `/api/photo/discard`,
`/api/photos`, `/api/preferences`, `/api/profile/name`, `/api/project-chat/message`,
`/api/project-chat/model`, `/api/project-chat/photo-message`, `/api/project-icon`,
`/api/projects`, `/api/projects/add`, `/api/projects/browse`, `/api/projects/context`,
`/api/projects/create-workspace`, `/api/projects/delete`, `/api/projects/group`,
`/api/projects/import`, `/api/projects/import/connect`, `/api/projects/import/disconnect`,
`/api/projects/inspect`, `/api/projects/opened`, `/api/projects/pin`,
`/api/projects/preferences`, `/api/projects/storage-review`, `/api/prompt-stash`,
`/api/prompt-stash/file`, `/api/provider-plugins`, `/api/provider-plugins/action`,
`/api/provider-plugins/detail`, `/api/provider-plugins/refresh-session`, `/api/providers`,
`/api/providers/antigravity`, `/api/providers/check`, `/api/providers/create`,
`/api/providers/remove`, `/api/providers/settings`, `/api/providers/update`,
`/api/providers/update-checks`, `/api/reconcile`, `/api/review`, `/api/review/proof`,
`/api/routines`, `/api/routines/webhook`, `/api/runtime/migration`, `/api/runtime/workers`,
`/api/secret/answer`, `/api/state`, `/api/terminals`, `/api/terminals/stop`, `/api/ui-theme`,
`/api/usage/limits`, `/api/usage/redeem`, `/api/usage/refresh`, `/api/usage/sidebar`,
`/api/workbench/action`, `/api/workbench/action/ack`, `/api/workbench/action/check`,
`/api/workbench/actions`, `/api/workbench/brief`, `/api/workbench/capabilities`,
`/api/workbench/changed-projects`, `/api/workbench/changelogs`, `/api/workbench/changes`,
`/api/workbench/chat-html`, `/api/workbench/client`, `/api/workbench/content`,
`/api/workbench/diff`, `/api/workbench/file`, `/api/workbench/files`,
`/api/workbench/github/pull-request`, `/api/workbench/github/pull-request/action`,
`/api/workbench/github/pull-request/diff`, `/api/workbench/github/pull-requests`,
`/api/workbench/live-pages`, `/api/workbench/servers`, `/api/workbench/targets`,
`/api/worker-activity`, `/api/desktop-updates`

---

## 2. SSE / Event Streams

| Stream | TypeScript | Blood | Status |
|--------|-----------|-------|--------|
| `/api/events` (main chat/state SSE) | server.ts:4190 | live_server.blood route 61 (`add_stream`) | done — full SSE with thread, terminals, host-update events |
| `/api/fleet/events` | server.ts:1412 | live_server.blood route 168 (`add_stream`) | done — fleet watch snapshot frames |
| `/api/desktop-browser/stream` | server.ts | desktop_browser_socket.blood | NDJSON stream |
| Heartbeat keep-alive | server.ts:1451,4531 | live_server.blood:198 `heartbeat_ms: 15000` | done |

---

## 3. Background Jobs

| Job | TypeScript cadence | Blood | Status |
|----|-------------------|-------|--------|
| Heartbeat tick (SSE keep-alive) | 15 s `setInterval` | live_server.blood:198 `heartbeat_ms: 15000` | done |
| Cache cleanup (`pruneTemporary`) | 24 h `setInterval` | `prune_render_cache` | Startup and daily, limited to expired flat SSR caches |
| Recovery / reconcile loop | 5 s `setInterval` | codex_worker: `deliver_worker_results` every 200 ms (chat lane) | done — tighter cadence than TypeScript |
| Hapstack update check | `HAPSTACK_CHECK_MS` | `serve_upkeep` calls `check_hapstack` when due | automatic when configured |
| Pull-request refresh | periodic `setInterval` | live_changes.blood `pulls` field → SSE push on change | done — event-driven instead of polling |
| Environment stream tick | `watchEnvironments` / `environmentStreams.tick()` | SSE `main` counter covers connection/environment changes | done — SSE push replaces tick |
| Routine scheduler tick | `tickRoutines()` | `run_routines` called from `deliver_background_work` (codex_worker) | done |
| Deployment catch-up | `deploymentCatchup.tick()` | `deployment_tick` in background_jobs.blood | Baseline, evidence and duplicate suppression tested offline |
| Native push poll | `push.poll()` / `/api/push/native` routes | `poll_push` in background_jobs.blood | Active with an APNs signing configuration |
| Agent refresh | `refreshAgents()` | triggered on thread/work changes via SSE | event-driven |

---

## 4. Provider Features

Covered by `backend/blood/providers.blood` and `backend/blood/claude_provider.blood`.

| Feature | TypeScript | Blood | Status |
|---------|-----------|-------|--------|
| Codex probe (version + auth) | ✓ | ✓ providers.blood:498 | done |
| Codex version gate ≥ 0.177.3 | ✓ | ✓ native_host.rs | done |
| Claude probe (auth + models) | ✓ | ✓ claude_provider.blood | done |
| Claude model list from CLI probe | partial | ✓ `claude_models_from_probe` | done |
| Claude model manifest fallback | ✓ | ✓ `CLAUDE_MODEL_MANIFEST_JSON` | done |
| Claude customModels merging | ✓ | ✓ `claude_merge_custom_models` | done |
| Grok probe | ✓ | ✓ providers.blood | done |
| OpenCode probe | ✓ | ✓ providers.blood | done |
| Pi probe | ✓ | ✓ providers.blood | done |
| Antigravity probe | ✓ | ✓ providers.blood | done |
| All TOT_BLOOD_* vars passed from desktop | ✓ | ✓ native_host.rs + service_start.blood | done |
| USER/LOGNAME passed to service env | ✓ | ✓ service_start.blood | done |
| Symlink binaryPath resolved at spawn | ✓ | ✓ providers.blood (Fs.resolve) | done |
| Provider context window (non-Codex) | partial | Grok, Pi and Antigravity use reported or catalog context sizes | provider-dependent |
| Provider usage limits (non-Codex) | provider-dependent | Claude get_usage, Grok billing, OpenCode Go and Antigravity CLI for default instances | Offline coverage only. Pi has no independent quota source here. |
| Provider plugin refresh-session | ✓ | ✓ `/api/provider-plugins/refresh-session` | done |

---

## 5. Tailscale / Private Network

Covered by `backend/blood/private_network.blood`.

| Feature | TypeScript | Blood | Status |
|---------|-----------|-------|--------|
| Detect system Tailscale CLI | ✓ | done — PATH lookup | done |
| Detect macOS Tailscale app bundle CLI | ✓ | done — falls back to `/Applications/Tailscale.app/Contents/MacOS/Tailscale` on macOS | done |
| Show install/running/signed-in/MagicDNS/HTTPS status | ✓ | checks CLI errors, BackendState, Self.DNSName and HTTPS capability | Linux fixtures |
| HTTPS capability check before serve | ✓ | checks Self.CapMap when available | done |
| Classify Tailscale stderr output | ✓ | done — `tailscale_error` maps not-logged-in, not-running, permission-denied, no-handler | done |
| Post-enable HTTPS address probe | ✓ | verifies the route reaches this host | done |
| Periodic route repair | ✓ | checks every 30 seconds and preserves live listeners | done |
| Turn-off-on-quit | ✓ | graceful exit removes only owned routes and preserves the enabled preference | done |
| Embedded Go helper | Optional | Blood manages the packaged helper when enabled | Lifecycle tested offline |
| Saved Serve address change notice | ✓ | Warns on a changed active address and respects fixed origins | done |
| Paired-device authorization on top of Tailscale | ✓ | done | done |
| Never use Funnel | ✓ | ✓ | done |

---

## 6. Desktop and native host startup

Rune verifies the package, reserves the port and supervises one Blood host.
The installed service names the exact executable, data directory, environment
and instance. A previous installation can only be selected for an explicit
offline import. The app never executes its service file.

## 7. Release package checks

Use [the staging instructions](blood-rune.md#stage-a-host-without-activating-it)
to create a package. The package validator rejects unexpected execution files
and edited assets. The service test starts the compiled host under a disposable
owner, checks the idle boundary, copies an older installation and prepares a
subsequent update. The desktop tests cover startup, a busy host, a failed
replacement and reopening a verified installation.

## 8. Migration and recovery

On Linux, run `backend/blood/test-packaging.sh upgrade "$stage/host"` for the
isolated upgrade scenario. It uses an offline peer and the previous schema in
`backend/blood-fixtures/upgrade`. It needs a private network namespace, SQLite
CLI, Git and the native compiler. No earlier program or live credentials are
required.

The fixture covers 158 events, projects, saved conversations and media,
interrupted work, provider continuation and recovery. Another case verifies
that a stale desktop update request stays behind and the user's policy
survives. Blood validates execution migration IDs and names and rejects
incompatible data. See [upgrading an installation](../scripts/UPGRADE.md)
for the scope of recovery. The test cannot establish the condition of an
individual installation.
## 9. Rune Desktop Client Calls

Derived from `apps/rune/src/` and known client contract.

| Feature | Status |
|---------|--------|
| `/api/state` snapshot fetch | done |
| `/api/chat/*` | done |
| `/api/providers/*` | done |
| `/api/workbench/*` | Partial. See the route inventory and simulator requirements above. |
| `/api/memory/*` | done |
| `/api/routines/*` | done |
| SSE event subscription (`/api/events`) | done in Blood (live_server.blood) |
| `/api/tasks` / `/api/tasks/events` | implemented, event settings use JSON over GET and POST |
| `/api/runtime/*` | status and instructions implemented, retired setup requests rejected |
| `/api/coordinator/*` | Status, activity and answers remain available for existing work |
| `/api/work/{id}` | Assignment detail |

---

## 10. Additional focused checks

- `scripts/tot suite milestone` covers handoff, execution, update identities and recovery.
- `scripts/tot eval` runs offline agent scenarios. Live provider use is separate.
- `backend/blood/test-network.sh HOST` exercises pairing and remote environments with private peers.
- `backend/blood/test-parallel.sh HOST` exercises connections and updates with offline peers.
- `backend/blood/test-dialog.sh HOST routines` checks scheduling with a disposable host.

Pass the absolute path to a compiled executable as `HOST`. These checks do
not exercise real service credentials, package publication, Apple notarization
or live Tailscale and iOS devices.
## Linux host measurements, December 26, 2026

Compared compiled Node at `a9064a588` with Blood release builds at `500d792cf` and with the state cache. Medians of four runs per host, alternating order, isolated fresh home and databases, no signed-in providers. Startup includes the first successful local state response. Each warm case uses 100 sequential HTTP reads over loopback with 5,000 synthetic messages for populated cases.

| Host metric | Node | Blood before | Blood with reuse |
| --- | ---: | ---: | ---: |
| First state (ms) | 2,730 | 31.9 | 30.4 |
| Warm resident memory (MiB) | 115.8 | 20.5 | 20.5 |
| Empty state (ms) | 0.339 | 1.225 | 0.171 |
| Latest message (ms) | 0.296 | 1.183 | 0.163 |
| Latest 50 messages (ms) | 0.416 | 1.754 | 0.178 |
| Latest 50 response (bytes) | 51,459 | 34,239 | 34,239 |

Both Blood versions reflected 80/80 direct SQLite edits on the next read (1.21 and 1.23 ms respectively). The old host did not observe those out-of-band edits immediately, so its timing is excluded for that case. Payloads differ even with identical message counts. This measures idle host requests, excluding UI rendering, live agent traffic and model latency.

A connection retains one latest state up to 1 MiB after authorization and chat sync. Changes on either connection invalidate it. A configured Hapstack status also expires at the next second. Pagination and tracked sends bypass reuse.

The old Node executable, staged chat runtime and compiled host totaled about 243 MiB before additional production dependencies. The new host executable measured 14.6 MiB. Both exclude shared viewers, the optional tailnet helper and Rune. These are uncompressed components, not installer sizes. Local Node backend packing, runtime staging and host compilation took 4.37, 0.47 and 0.56 seconds. Blood release compilation took 15.45 seconds in a fresh build directory with compiler cache available and 6.44 seconds on an incremental build. These timings exclude toolchain installation, UI builds, signing and CI setup.
