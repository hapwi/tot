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

The latest published release is [`0.6.0-alpha.31`](https://github.com/hapwi/tot/releases/tag/v0.6.0-alpha.31); its publication and package checks are recorded in [the changelog](CHANGELOG.md#060-alpha31---2026-10-25).

A locally runnable companion with T3 OAuth onboarding, a persistent conversation, durable assignment tracking, bundled optional Hapstack workflows, a workspace overview and a customizable animated Tot. Execution uses T3 Code’s Orchestrator V2 MCP API.

The current release candidate is `0.6.0-alpha.33`; publication is pending.

## First build

Establish a supported connection to T3 Code, then build the smallest complete experience: chat with Tot, delegate a bounded task, see its activity, and receive a result linked to the actual T3 work. Start with one connected project before expanding across projects.

## Run locally

Requires Node.js 24 or later and a running T3 Code environment with external MCP OAuth support.

```sh
npm install
npm run build
npm start
```

Open **http://127.0.0.1:4317**. Connect through T3’s own approval screen, choose **Supervised** access (or an existing broader grant), then select Tot’s main provider/model. Tot sees all projects authorized by that T3 connection; no project choice is required. T3 may ask for a one-time pairing code from its Settings → Connections. Do not paste credentials into Tot chat. Provider login/install remains in T3; Tot never installs providers.

Start with a bounded request such as “Read the README and report the next useful step; do not edit files or launch agents.” Progress, permission blockers and results appear in chat. The agents tray opens real work in a separate read-only view. Approve actions or answer blocking questions in T3. “Reconcile saved work” resumes inspection after connection problems. Restarting Tot retains the conversation and work identities.

Settings contain the main model selection, the Hapstack toggle, Tot appearance/color/name/motion and connection renewal. The overview icon opens workspace activity; the same view appears after 15 minutes without interaction. Counts are real metadata with explicit coverage limits.

Optional environment variables:

- `TOT_PORT`: local port (default `4317`).
- `TOT_DATA_DIR`: separate private state directory for an isolated instance. The default is `$XDG_DATA_HOME/tot` or `~/.local/share/tot`.

The React/Vite/shadcn frontend requires its local dependencies and a production build. T3 remains the agent runtime; no paid provider SDK or parallel runtime is embedded. Keep the private data directory out of source control and backups you share; it contains your conversation and Tot’s own authorization.

## Linux desktop workbench

Tot Desktop connects to the existing local service at `http://127.0.0.1:4317`. Keep that service running. The desktop shell never starts a second server or opens a second conversation database.

```sh
npm run build
npm run desktop:build
npm run desktop:install
```

Open **Tot** from the application launcher, or run `~/.local/bin/tot-desktop`. For development, `npm run desktop` opens the shell directly from this checkout. `TOT_DESKTOP_SERVICE` may select another exact loopback HTTP origin.

Tot’s desktop Browser runs on the computer where you open it. Mac tabs stay on the Mac, with local logins, clicking and typing; Linux tabs stay on Linux. Tot’s separate backend sends native automation commands to the requesting desktop over its authenticated connection. Desktop browsing needs no take-control/hand-back switch. Web clients retain the host browser stream. Use Tailscale HTTPS between devices and a reachable host address such as `http://haplinux:3000` for Linux development pages viewed from Mac. See [browsing and specialists](docs/shared-browser-and-specialists.md).

The workbench's file browser and Git changes are read-only views of authorized registered project roots on this machine. They do not imply that a remote T3 filesystem or a worker's separate worktree is available. Secret/runtime/build paths are excluded, and symlinks cannot escape a project root. T3 still owns execution and permissions. An unavailable terminal is not presented as a working control.

## Implementation and verification

See [browser performance](docs/browser-performance.md) for combined browser actions, persistent device transport and opt-in timing diagnostics.

See [integration findings](docs/integration-research.md) and [local architecture and limitations](docs/local-architecture.md). The targeted milestone checks run with `npm run test:milestone`; they cover persistence, recovery without duplicate launches/sends, project context scope, failure reporting, OAuth callback validation and the workflow toggle. They use an isolated test store and controlled T3 responses; they do not establish a live provider run.

The current API supplies coordinator instructions as message context; it does not expose a separate external system-prompt field. External MCP authorization is expiring and cannot subscribe to T3’s WebSocket feed. Tot uses bounded MCP waits while work is active and no model calls while idle. Full remote PR inventory, complex goal hierarchies, OS installation and automatic global workspace event subscriptions are outside this first slice.

## Private access from another device

A loopback instance can be shared over an existing private Tailscale network using Tailscale Serve. The current development session has a private `haplinux:3000` entry point that redirects to its HTTPS app address. The Mac must be connected to that tailnet. Nothing was published through Funnel.

For another installation, configure `.env.local` (ignored by Git) with `TOT_PUBLIC_ORIGIN` for the HTTPS app address, `TOT_T3_PUBLIC_ENDPOINT` for T3's separately reachable HTTPS endpoint, and comma-separated `TOT_ALLOWED_ORIGINS` for any private HTTP entry points. Proxy those to Tot and T3 with Tailscale Serve. The service still binds loopback. Tot checks exact configured hosts/origins; it does not accept arbitrary remote T3 endpoints. Keep those listeners inside your authorized private audience. Pairing and callbacks must use addresses reachable from the browser's device, not the server's localhost.

High-resolution Tot marks and their built-in imagegen prompts are recorded in [visual direction and assets](docs/visual-direction.md).

## Workspace-wide chat redesign

Tot now chooses only a main provider/model in onboarding. Its coordinator uses a neutral T3-managed scratch workspace and receives the full authorized project inventory. Repository selection follows the conversation rather than a compulsory setup field. Existing chat, assignments and project knowledge are retained. Project-specific facts remain explicitly labelled and are stored separately from workspace-level goals/preferences.

Claude rebuilt the frontend with React, Vite, Tailwind and actual shadcn/ui conversation/message/composer components. Development UI dependencies are local to this project; T3 continues to own execution, sessions, permissions and workspace operations. Generated companion variants with integrated eyes live in `public/assets/tot-*-face.png`; prompts are recorded in [the asset manifest](docs/tot-companion-prompts.json).


Chat now supports photo uploads, expandable assistant images, video playback and sandboxed published HTML visuals. Settings → Preferences has reply-detail and progress-update toggles; Settings → Companion contains appearance, color and Light/Dark/System theme. Overview is informational and excludes settled historical PR links. Vite+ can run this existing project via `vp run build` and `vp run dev`; the project is still configured with Vite, so the Vite+ migration warning is expected.
