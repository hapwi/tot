# Tot

Your head developer, powered by T3 Code.

Tot is a separately installed companion to T3 Code. It acts as a persistent project lead and head developer who reports to you, knows your connected projects, and takes responsibility for the development work you delegate.

You talk to Tot through a simple, clean, modern chat interface. Tot coordinates coding agents through T3 Code's Orchestrator V2 and keeps you informed about work in progress, completed results, and decisions that need your judgment.

## Product direction

- One primary conversation with Tot across connected projects.
- Compact, useful visibility into what Tot and its workers are doing.
- Secondary controls for project details, activity, and customization, revealed when needed.
- Durable project knowledge and unfinished-work tracking across sessions and restarts.
- Follow-through on delegated work, within the permissions and priorities you set.

Read the [product brief](docs/product-brief.md) before implementation.

## Status

A locally runnable Tot chat with its own persistent provider session, conversation, durable assignment tracking, bundled optional Hapstack workflows and a customizable animated Tot. Project execution connects separately through T3 Code’s Orchestrator V2 MCP API.

## First build

Establish a supported connection to T3 Code, then build the smallest complete experience: chat with Tot, delegate a bounded task, see its activity, and receive a result linked to the actual T3 work. Start with one connected project before expanding across projects.

## Run locally

Requires Node.js 24 or later and your normal T3 Code environment with external MCP OAuth support for project workers. Tot Code uses the matching pinned T3 backend and web client: T3 owns the composer, dispatch, sessions, streaming, timeline and provider controls. Tot adds its companion shell, identity, memory, ownership and result cards. The optional normal-T3 connection controls the user's separate project environment through its actual MCP tools.

Once the Tot-owned coordinator is configured, normal chat, saved replies, local attachments and Tot activity work independently of T3 authorization and discovery. The native provider session retains genuine user and assistant turns. Tot retrieves older history or project context only when needed; it does not fetch the current message on every input. Unavailable T3 project tools do not disable the conversation. The web and desktop clients use this same Tot service and history over the existing private connection.

```sh
npm install
npm run build
npm start
```

Open **http://127.0.0.1:4317**. Connect through T3’s own approval screen, choose **Supervised** access (or an existing broader grant), then select Tot’s main provider/model. Tot sees all projects authorized by that T3 connection; no project choice is required. T3 may ask for a one-time pairing code from its Settings → Connections. Do not paste credentials into Tot chat. The normal T3 approval is for projects only. Tot Chat reuses explicitly configured, logged-in provider CLIs through its own supported provider settings; it never copies tokens or private T3 auth overlays.

Start with a bounded request such as “Read the README and report the next useful step; do not edit files or launch agents.” Progress, permission blockers and results appear in chat. The agents tray opens real work in a separate read-only view. Approve actions or answer blocking questions in T3. “Reconcile saved work” resumes inspection after connection problems. Restarting Tot retains the conversation and work identities.

Settings contain model selection, the Hapstack toggle, Tot appearance/color/motion, the personal Bot name, normal worker connection renewal, and Tot-owned coordinator setup. See [managed runtime setup](docs/managed-runtime.md) for its separate approval and safe handoff. Existing installations keep their current coordinator until that handoff is acknowledged.

Optional environment variables:

- `TOT_PORT`: local port (default `4317`).
- `TOT_DATA_DIR`: separate private state directory for an isolated instance. The default is `$XDG_DATA_HOME/tot` or `~/.local/share/tot`.

The companion frontend requires its local dependencies and a production build. `npm run chat:build` builds the frozen T3 backend; `npm run chat:web:build` builds the matching web client. Both validate the pinned archives and apply reviewable local patches. After committing a clean build, `npm run chat:web:activate` activates its verified immutable client package; restart the Tot service only at an authorized idle boundary. Browser authorization uses T3's supported pairing/session exchange, with HttpOnly cookies tied to Tot device access. Read-only devices retain the existing read-only surface. Normal T3 remains the project-worker runtime and is never updated by these builds. See [the integration boundary](docs/t3-chat-baseline.md). Keep the private data directory out of source control and backups you share; it contains your conversation and Tot’s own authorization.

## Linux desktop workbench

Tot Desktop connects to the existing local service at `http://127.0.0.1:4317`. Keep that service running. The desktop shell never starts a second server or opens a second conversation database.

```sh
npm run build
npm run desktop:build
npm run desktop:install
```

The Linux installer preserves the single Tot service, normal T3 app and existing conversation data. Configure the existing provider CLI, exact catalog choice and separate worker event pairing in Settings → Connection, then complete the acknowledged handoff. Final installation and actual Tot restart/relaunch require the complete integrated development batch.

Open **Tot** from the application launcher, or run `~/.local/bin/tot-desktop`. For development, `npm run desktop` opens the shell directly from this checkout. `TOT_DESKTOP_SERVICE` may select another exact loopback HTTP origin.

The installed shell provides sandboxed native project browser tabs. Navigation and capture are manual controls. T3's agent browser automation remains in T3; its external MCP interface cannot register Tot's native guest as an automation host. Phone and web continue to use the same service and show native previews as desktop-only.

The workbench's Files and Changes are read-only views of an authorized project checkout or an explicitly selected T3 thread's verified local Git worktree. Workspace paths are resolved by the service; stale, missing and remote workspaces report an error. Changes can show uncommitted work or a committed branch range against its base. Secret/runtime/build paths are excluded, and symlinks cannot escape a project root. T3 still owns execution and permissions. An unavailable terminal is not presented as a working control.

## Apple Silicon Mac client

`npm run desktop:build:mac` packages a native arm64 `Tot.app` ZIP using the installed Electron runtime. On macOS 13 or newer, the app asks for your existing private Linux Tot HTTPS address and connects to that same conversation and runtime over Tailscale. Node and T3 are not required on the Mac. Linux packaging and installation remain separate.

See [desktop installation](docs/desktop-install.md) for private GitHub development snapshots, private review downloads, and signing and preview limitations. Development pushes keep the current candidate version, now 0.4.0-alpha.1, and identify the exact commit and successful Actions run. They do not create a release. The Mac bundle has no Tot Developer ID signature or notarization, and Mac launch and Gatekeeper acceptance remain unverified.

## Implementation and verification

See [integration findings](docs/integration-research.md) and [local architecture and limitations](docs/local-architecture.md). The targeted milestone checks run with `npm run test:milestone`; they cover persistence, recovery without duplicate launches/sends, project context scope, failure reporting, OAuth callback validation and the workflow toggle. They use an isolated test store and controlled T3 responses; they do not establish a live provider run.

Legacy coordinator references keep their original T3 message-context path until acknowledged cutover. The Tot-owned adapter separates compact developer instructions from genuine user messages and receives public coordinator events directly. Worker WebSocket events require their own supported read-only pairing grant; MCP OAuth does not grant that access. Full remote PR inventory, complex goal hierarchies, OS installation and automatic global workspace event subscriptions are outside this first slice.

## Private access from another device

A loopback instance can be shared over an existing private Tailscale network using Tailscale Serve. The current development session has a private `haplinux:3000` entry point that redirects to its HTTPS app address. The Mac must be connected to that tailnet. Nothing was published through Funnel.

For another installation, configure `.env.local` (ignored by Git) with `TOT_PUBLIC_ORIGIN` for the HTTPS app address, `TOT_T3_PUBLIC_ENDPOINT` for T3's separately reachable HTTPS endpoint, and comma-separated `TOT_ALLOWED_ORIGINS` for any private HTTP entry points. Proxy those to Tot and T3 with Tailscale Serve. The service still binds loopback. Tot checks exact configured hosts/origins; it does not accept arbitrary remote T3 endpoints. Keep those listeners inside your authorized private audience. Pairing and callbacks must use addresses reachable from the browser's device, not the server's localhost.

High-resolution Tot marks and their built-in imagegen prompts are recorded in [visual direction and assets](docs/visual-direction.md).

## Workspace-wide chat redesign

Tot now chooses only a main provider/model in onboarding. Its coordinator uses a neutral workspace and retrieves bounded relevant project inventory through scoped tools. Legacy T3 scratch references remain intact until acknowledged handoff. Repository selection follows the conversation rather than a compulsory setup field. Existing chat, assignments and project knowledge are retained. Project-specific facts remain explicitly labelled and are stored separately from workspace-level goals/preferences.

Claude rebuilt the frontend with React, Vite, Tailwind and actual shadcn/ui conversation/message/composer components. Development UI dependencies are local to this project; T3 continues to own execution, sessions, permissions and workspace operations. Generated companion variants with integrated eyes live in `public/assets/tot-*-face.png`; prompts are recorded in [the asset manifest](docs/tot-companion-prompts.json).


Chat now supports photo uploads, expandable assistant images, video playback and sandboxed published HTML visuals. Settings → Preferences has reply-detail and progress-update toggles; Settings → Companion contains appearance, color and Light/Dark/System theme. Vite+ can run this existing project via `vp run build` and `vp run dev`; the project is still configured with Vite, so the Vite+ migration warning is expected.

Release history is recorded in [CHANGELOG.md](CHANGELOG.md). Version 0.4.0-alpha.1 remains an Unreleased review candidate. All future releases default to alpha until the user changes [the release policy](docs/release-policy.md). Private development branch pushes and CI snapshots are permitted; an official release requires the user's instruction to ship.

## Local review work-area additions

Tot can request supported navigation inside the originating Tot app. Actions open existing worker chats, assignments, authorized Files and Changes, rendered changelogs, desktop previews, or the main conversation. The app must acknowledge its actual destination before Tot reports it open. Hidden, disconnected, unassociated, or unsupported clients report unavailable. Existing requests from before client association cannot focus another device. T3 remains execution and authentication. Tot activity is a read-only view of public event labels, with the main composer still using the durable request queue.

Compact project goal cards appear inline in the conversation for accepted project work. They retain original requests, related corrections, exact owners, evidence and next steps. Refine goal attaches a correction to the unfinished goal. It does not stop or restart its worker. A worker's completed turn is not delivery, and local review is separate from a verified shipped release.

The work-area add menu includes Changelog for the selected project and workspace. It renders existing conventional changelog Markdown and refreshes the selected visible file. Discovery is bounded and excludes private and build paths. Missing files produce an empty state. No target-project files are created.
