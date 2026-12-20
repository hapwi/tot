<p align="center">
  <img src="public/assets/tot-marble.png" alt="Tot marble" width="96">
</p>

<h1 align="center">Tot Bot</h1>
<p align="center"><strong>Your persistent head developer and project lead.</strong></p>

> **Early WIP.** Tot is in early, active development. Capabilities and setup may be incomplete and can change.

The current release includes Tot-owned project execution and its matching backend. Older installed builds require an update to use that workflow.

Talk through the outcome you want. Tot runs focused project threads in its own backend while keeping the main conversation available. Review changes, progress and results in the same app.

In Host mode, Tot keeps serving its connected devices and running eligible work after you close its window. Quit Tot explicitly to stop this computer’s host. Connecting clients control the same Tot instance and do not start another host. Updates use the in-app updater.

Tot is your project lead across your repository folders. It keeps project knowledge, decisions and accepted work beyond a single model session, and owns project execution through its bundled Orchestrator V2 engine.

**Tot owns project work.** Add an existing repository in Settings → Projects. Previously connected local T3 projects are imported by folder when the capable Tot backend activates; their code and existing T3 threads stay in place. Regular T3 Code is a separate app and is not required for new work. See [project ownership and import](docs/owned-projects.md).

<p align="center"><a href="#how-it-works">How it works</a> · <a href="#why-tot">Why Tot</a> · <a href="#current-release-and-product-direction">Release and direction</a> · <a href="#get-started">Get started</a></p>

<p align="center">
  <img src="docs/images/tot-conversation.png" alt="Tot coordinates an empty-state improvement in Juniper Notes" width="760">
</p>

## How it works

### 1. Give Tot an outcome and a boundary

> Make the empty notes screen clearer in Juniper Notes. Keep the change local for review.

Discuss the problem, set the scope and say what needs your approval. Ordinary conversation stays conversation. Tot records the thread and run that own each accepted request.

Your chat with Tot is the continuing conversation. **The coding worker is a separate Tot project thread.** Private coordination also runs in its own threads.

### 2. Follow the work without losing the conversation

Tot records the accepted worker identity and dispatch receipt, keeps progress tied to the request, and brings back useful results or blocking questions. Related corrections continue with the accepted owner.

> Keep the new copy, but make the action keyboard-accessible. Continue this work. Do not ship it.

The worker thread remains inspectable. Tot's saved references and acceptance checks help reconcile uncertain sends instead of treating a missing response as permission to launch the work again.

![An assignment showing the request, worker, progress, outcome and delivery status](docs/images/tot-assignment.png)

### 3. Review the result and choose the next step

Ask what changed, inspect Files, Changes or Changelog, and open a worker's result when needed. PR cards show recorded pull-request references; shipment cards show verified release evidence when available. A worker finishing its turn is not proof that the requested change was delivered or released.

Desktop provides project browser previews alongside chat. Tot also exposes browser and HTML tools in its own conversation. Local file and Git views depend on an authorized workspace available to the Tot host.

Open **Work area → + → Simulator** to preview an iPhone app without installing it on a phone. Use Xcode on the Tot host if it’s a Mac, or connect a Mac over SSH. If the iOS runtime is missing, choose **Install iOS runtime** in the tab. Main Tot, personas, and workers can discover and drive an already-open simulator when their agent device access is enabled. Project bots coordinate simulator work through their workers. Closing the Simulator tab ends the selected session without shutting down the Mac’s simulator.

To test a build, ask Tot to build for iOS Simulator on the connected Mac, install the build on the iPhone already open in the work area, and verify the requested behavior there. Tot uses its own simulator tools, even if the desktop client is on Linux. It does not use the physical iPhone or require a separate T3 Code app.

![Tot's Changes view showing an empty-state component diff](docs/images/tot-changes.png)

Reviewing a change does not authorize a release. Keep it local, request a correction, or explicitly authorize the next delivery step. Repository policy, T3 permissions, stops and action-specific approval gates still apply.

## Why Tot

### Continue the project, not just the last prompt

Return to a project and ask, "What still needs review, and why did we choose this approach?" Tot retains conversation history, project-scoped knowledge, decisions and accepted-work references in durable state. Relevant context can be retrieved when needed rather than relying on the model's current context window alone.

Persistence does not mean perfect recall. Tot still needs the right project context and current evidence before acting. See [project verification](docs/project-verification.md) for how Tot reuses feature state and corrections without treating them as live proof.

### Keep implementation attached to its owner

A follow-up such as "Keep the change, but add keyboard support" belongs with the accepted work. Tot tracks actual T3 thread and run identities so related corrections can retain their owner. This gives you a path back to the worker, its activity and the original scope when a result needs another pass.

### Ask for evidence you can inspect

"Is this ready to review?" and "Which version contains it?" are different questions. Tot brings together recorded progress, worker results, PR references and verified shipment receipts. Files, diffs, Markdown results and preview links let you examine the work instead of relying only on an assistant's completion message.

These views cover connected, recorded work. They are not a complete inventory of every remote PR or release.

### Delegate routine work while keeping consequential decisions

You can authorize a bounded local change while retaining control over merging, shipping and external actions. Tot coordinates through Tot’s native permissions and keeps permission requests separate from ordinary conversation. It can use existing context for routine clarifications; an explicit approval gate still needs the required authorization.

## Current release and product direction

Find the current desktop installers on the [latest stable release](https://github.com/hapwi/tot/releases/latest). Tot supports an ongoing conversation, durable project knowledge, project threads, local file and Git views, and pull request and verified shipment cards. Availability depends on the installed client and host, provider readiness, connection grants, and workspace access. Existing alpha clients require a one-time manual stable installation before in-app updates can select official stable releases. iPhone uses independent development builds.

- Optional built-in Tailscale hosting gives the Tot host its own private HTTPS address. Connecting devices keep using Tailscale and pair with the same host. See [private connections](docs/private-network.md).
- Threads shows project work and its current activity. Result cards open the exact worker run. Follow-ups retain their next step, and routines are available in Settings.
- Tot owns recurring routines in its database and scheduler. Ask for an interval or a timezone-aware daily or weekday schedule. Routines have run history and pause/resume controls; occurrences run in Tot chat rather than creating T3 scheduled tasks.
- Tot owns its provider configuration in **Providers** settings. Existing settings and sign-ins are retained; ongoing mirroring from regular T3 is stopped. A listed model still needs usable authentication on the selected Tot host.
- Desktop clients offer app update checks and release notes. Linux and Mac support in-app updates, including controller-requested host updates and eligible working-thread recovery. Mac releases are signed and notarized. Provider updates are separate, explicit actions.
- Pebble is the default companion and permanent app logo. The conversation can also use Loop or Drop, with color and motion preferences.

The [changelog](CHANGELOG.md) separates published versions, pending candidates and unreleased changes. Publication records do not establish installation on your device, a live provider update, or fresh-device pairing acceptance. These staged screenshots illustrate the workflow; they are not runtime acceptance evidence.

Tot can continue authorized work when results or prerequisites arrive. Stops, holds, pending questions, uncertain delivery, and action-specific approval gates remain binding. Reliable autonomous completion of arbitrary project goals is not established.

Settings → **Apps & connections** searches supported provider-native catalogs and manages installed user-profile packages. Available actions and native sign-in/trust requirements depend on the provider. Authentication stays in the provider. See the [compatibility and usage guide](docs/provider-plugins.md).

Tot’s [shared skill library](docs/shared-skills.md) keeps the same pinned instructions, references and scripts available to Tot, personas, project bots and native workers across providers.

Each Tot Desktop instance opens and controls its own local Browser tabs and logins, including a Mac connected to a Linux backend. Tot and personas use the browser on the requesting device. Native interaction is immediate and requires no viewer takeover. Requests from the native iPhone app use a connected desktop browser in the background, preferring the hosting workstation. In the Work browser, **Sign in privately** keeps the tab out of Tot's browser tools while using the same local session. The default Chromium browser supports compatible Chrome Web Store extensions. Mac packages include their own browser engine and use a separate profile from previous builds. See [browser login support](docs/browser-login-support.md) for platform limits.

Long conversations load in bounded pages and restore compact snapshots while keeping older history and cursor-based reconnect. See the [implementation and measured fixture limits](docs/performance/connect-thread-performance.md).

## Get started

Tot has versioned desktop downloads. On supported desktop platforms, choose whether this computer hosts Tot or connects to an existing Tot. The host keeps the conversation and private state and runs Tot's configured provider. A published package does not prove setup on your device.

1. Download the Linux x64 AppImage or Apple Silicon Mac DMG from the [latest stable release](https://github.com/hapwi/tot-releases/releases/latest). On Mac, open the DMG and drag Tot into Applications. Intel Mac and universal builds are unsupported.
2. Choose **Host on this computer** or **Connect to existing Tot** during desktop onboarding. Linux and Apple Silicon Mac can host locally or connect to an existing Tot. The native iPhone app connects to the chosen host's conversation and private state. It does not need another backend or its own provider installation.
3. Configure a usable provider on the Tot host and select Tot's model. Provider configuration and authentication are distinct. A remote regular-T3 connection does not supply remote provider execution or transferable logins.
4. Open **Settings → Projects** to add repository folders on the Tot host. The desktop folder picker is available on the host computer; remote clients enter a host-folder path. Existing connected local T3 repositories import automatically on activation, with retry and per-folder errors in Projects settings.

For a first request:

> Read this project's README and suggest one useful next step. Do not edit files or launch workers.

The current [installer source](scripts/install.sh) supports an explicit version and local or private HTTPS artifact sources, with manifest and checksum checks. It never publishes. Host provisioning and device approval are separate from downloading a client. The desktop app owns hosting on Linux and macOS. See [host app lifecycle](docs/app-host-lifecycle.md) for window close, Quit, and moving an older system-service installation under the app.

The [desktop](docs/desktop-install.md) and [managed runtime](docs/managed-runtime.md) guides describe setup and its acceptance limits. Match instructions to your selected release and current scripts. A complete fresh-machine walkthrough, new-device pairing, and browser-download Mac quarantine acceptance were not verified for this README. Embedded browsing is desktop-only; host-side Files, Git, and shipment inspection of remote worker computers remains unavailable.

## License

[MIT](LICENSE) applies to Tot-owned code. Third-party code and assets keep their own terms and notices. Keep required notices and attribution in every build. Desktop packages retain `Tot-LICENSE.txt`, `T3-LICENSE.txt`, `Rune-NOTICES.txt`, and notices for the bundled host and dependencies. Redistribution rights for the Cursor and Claude Agent SDKs remain unverified. Keep distribution private until redistribution is cleared for the exact packages and platforms or the affected packages are no longer bundled.

Before making Tot public, inventory dependencies in the bundles and staged packages. Verify notices in each artifact. Confirm the rights to license contributions and use product and vendor marks. Check Git history for private data. Follow the [Linux browser media distribution restrictions](docs/linux-browser-media.md#distribution).

## For developers

Read the [product brief](docs/product-brief.md), [project ownership](docs/owned-projects.md), and [T3 source baseline](docs/t3-chat-baseline.md). Tot owns conversation, background coordination and project execution in separate threads of its pinned backend. T3 remains the read-only source reference; legacy external workers retain their original identities and gates.

### Parallel development

Keep the primary checkout on `main`. For each independent PR, choose **New worktree** in T3 Code with **From main (remote)** and **Start from remote** enabled. From the command line, run `git fetch origin` and then `git worktree add --no-track -b my-change ../tot-my-change origin/main` with a unique branch and path. Continue related work in the same checkout. For a stacked PR, start from its parent branch.

Push the topic branch and open a PR. Refresh the base before merging and resolve any conflicts in the PR worktree. After merge, fetch again and run `git merge --ff-only origin/main` in the clean, idle primary checkout on `main`. If local sync is blocked, preserve that checkout. New work can still start from the fetched remote branch.

<details>
<summary>Development commands and setup details</summary>

Current source requires **Node.js 26.15.1+ (26.x LTS)**, [Vite+](https://viteplus.dev) (`vp`) and Bun, the pinned `packageManager`. Run `vp install` to install the locked dependencies from `bun.lock`; use the existing pinned dependencies without upgrades.

The current package scripts include:

```sh
vp run test           # lint, type checks, Rust Clippy, Node and Rune tests, plus iOS build on Mac
vp run test:unit      # Node tests only
vp run build          # embedded Office viewer assets
vp run chat:build     # pinned Tot Chat backend
vp run start         # companion service, default port 4317
vp run desktop            # open the native Rune workspace
vp run desktop:dev        # build and open Tot Development with its own local host
vp run desktop:build      # package the Rune app and bundled host for this platform
vp run desktop:build:mac  # package on an Apple Silicon Mac
vp run desktop:verify linux-x64  # verify staged Linux release assets
```

These are source-development commands, not a complete installer. The backend build uses `backend/` directly and invokes pnpm with the frozen lockfile. `vp run dev:server` watches the Node service. For native UI development use `vp run desktop:dev`. Older guides for the standalone web interface do not apply to this checkout. Installed-host updates and conversation handoffs retain their guarded activation boundaries. These operations do not update regular T3 Code.

### Test a desktop PR before release

In a clean checkout of the PR or `origin/main`, run `vp install` and `vp run desktop:dev`
with Node.js 26.15.1+ (26.x LTS), Vite+, Bun, pnpm, Rust, and the platform's native Rune build prerequisites.
The command builds the native Rune app and the matching backend, then opens **Tot Development**
with both services bound to private loopback ports. It uses fresh host, client, and browser
state and does not install an app, register a background service, or attach to the installed
Tot. Configure a test provider in the dev window if you need to run models. Closing the window
stops both dev services. The terminal prints the temporary state path for finding logs.

Run `vp run desktop:dev --check` to verify startup without opening the window.
Use a separate checkout if another worker is editing or building Tot.

To run the dev host on Linux and the dev app on a Mac, check out the same revision on both.
Run `vp run desktop:dev --host-only --mac mac` on Linux (where `mac` is the SSH
alias). Run the printed `--connect PORT INSTANCE_ID` command on the Mac. The SSH
connection forwards only the Linux dev port to Mac loopback. The app checks the specific
dev host and source revision before opening, without using installed Tot's pairing or
config. The host stays on Linux when the Mac window closes.

### Behavior evals

`node evals/dev.ts setup` builds a disposable dev Tot (instance `dev`, ports 4417–4419, data in `~/.local/share/tot-dev`) with two small projects and snapshots it. It needs a clean checkout whose `vp run chat:build` artifact matches `HEAD`. `node evals/run.ts [scenario ...]` restores that snapshot before each scenario, sends messages the way the composer does, and checks what Tot actually did. Scenarios live in `evals/scenarios.ts`. Runs make real model calls with your configured provider.

The [environment example](.env.example) lists optional settings. `TOT_PORT` defaults to `4317`. `TOT_DATA_DIR` defaults to `$XDG_DATA_HOME/tot` or `~/.local/share/tot` and contains private conversation and authorization state. Keep it outside source control and shared artifacts. Keep logins and pairing credentials out of chat.

Tot does not serve a standalone browser or Home Screen app. The host still serves the API and the document viewer used by native clients. Remote access needs the configured private HTTPS origin, scoped client access and reachable callback addresses. A remote regular-T3 connection supports worker orchestration, but its reported checkout paths do not establish local file access.

</details>

Tot is a standalone app with its own backend derived from T3 Code. That source retains the [T3 Code MIT license](backend/LICENSE). The bundled Hapstack guidance retains its [MIT license](vendor/hapstack/LICENSE).

See [CHANGELOG.md](CHANGELOG.md) for version history and [image provenance](docs/images/README.md) for the fictional demo walkthrough.

See [Build and QA storage](docs/build-storage.md) for cache reuse, read-only disk reporting, and scratch cleanup.

Build and publish native desktop releases without GitHub Actions using the [local release workflow](docs/local-releases.md). In-app updates use the same verified release assets.
