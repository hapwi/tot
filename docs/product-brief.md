# Tot product brief

## Role

Each Tot-owned project has a persistent bot with its own conversation in the project. Tot coordinates across projects. Selecting a project with `/` sends to its bot, with the option to attach personas. The bot retains the request, delegates independent assignments to native threads in the project, integrates their results, and replies directly. Project bots follow Tot’s model unless the user chooses an override in Providers settings.

Tot is an employee who reports to the user: their main project lead and head developer. The user delegates outcomes to Tot. Tot handles planning, assigning work, tracking progress, and following through. It brings the user decisions that actually require their judgment.

Tot is a standalone application that owns projects and project execution; normal T3 Code remains separate. Tot owns its client, chat backend and persistent project-lead harness. Study and reuse T3's open-source implementation to match its performance and reliable chat behavior: provider configuration, models, thread lifecycle, message dispatch, streaming, activity, scrolling and controls. T3 is the implementation reference. New project work runs in Tot’s own backend; prior external T3 work retains its original execution identity. See the [Tot client migration plan](tot-client-migration.md) and [current implementation source trace](t3-chat-baseline.md).

The intended experience is a persistent assistant like Grok Bot, OpenAI dot or Claude Duet, built around T3 Code’s actual thread, composer, tool activity and notification behavior. Ordinary messages are conversation turns; only accepted project goals become assignments. Tot’s orchestrator controls the separately connected normal T3 app for project work.

The current product focus is heavy development work. Build a local-first persistent development lead using T3's supported providers, with Tot-owned configuration and durable request ownership across the ongoing conversation. Prioritize multiple repositories, long-running implementation and investigation, correctly scoped concurrent workers, interruptions, provider/model changes, and verified Git, PR and release delivery. Keep the developer in control of local and remote worker computers, permissions, costs and consequential actions.

Worker transcripts are read-only for ordinary messages. Send follow-ups through Main Tot or the owning project bot. Direct worker controls can pause, resume, or settle without sending a message.

A requested change to existing paused work is bounded work in that same thread. Keep its broader scope paused, authorize only the new change from the current user's words, and show temporary activity while applying it. After reporting the change, ask whether to continue the broader work or leave it paused; leave it paused unless the user explicitly resumes it. A scoped contribution neither completes the paused work nor releases unrelated stops, decisions, dependencies or shipment gates.

Parallel project execution is a core workflow. Tot keeps one primary conversation while independent accepted outcomes advance in correctly bound Tot project threads. Project threads are the unit of work; their run state (running, waiting, finished) is owned by the native host, not a separate saved task status. Related follow-ups return to the existing thread, worker results continue in the main conversation as notifications keyed to their exact thread and run, and every handoff retains the exact project, environment, thread and run. Blockers, approvals and paused scope live on the thread or conversation. Each accepted dispatch records the request it acts for, so project workers, private children and personas keep the initiating request's authority, browser and sign-ins across follow-ups, provider changes and result turns without the user reauthorizing in another thread. That inheritance never widens external actions beyond the initiating request or bypasses stops, holds, credential boundaries or approval gates. Isolate concurrent writers and respect shared-file dependencies. Glanceable activity derives directly from active threads; there is no separate Tasks list for the user to manage. Older task links open the thread that owned the work. Personas may be saved with their own provider, model and authorized project, and still share the requesting device's browser and sign-ins in their own tabs.

Judge reliability by developer outcomes: accepted work remains accounted for when new questions arrive; blocked work retains its next step while independent authorized work continues; restarting or reconnecting preserves exact owners and prevents duplicate actions. A provider turn ending is not task completion, and a task is not identical to the worker advancing it. Report working, waiting for input, blocked, ready for review and shipped from actual evidence. Reusable specialists are bounded native child tasks with a saved job, anti-jobs, voice and wake policy. Tot retains orchestration and result synthesis. Project implementation still uses correctly bound Tot project workers under the existing authorization rules.

Tot's competitive focus is a local-first project lead: the user's own host, local tools and project context, model choice, durable follow-through and evidence of completion. A vendor-hosted virtual computer is not a prerequisite. Tot should understand its own application and use supported app controls to open requested pages in the desktop's in-app Browser, navigate existing tabs and show relevant work while keeping the composer available. Distinguish general web pages from project previews; neither an unrelated project nor another application's browser should be required to open a page. Confirm the actual visible client/tab and report unavailable capabilities accurately. Desktop browsers execute on the requesting device with native user input and local logins. Tot routes automation through its authenticated host connection to that device; a disconnected desktop never silently falls back to the host browser. Web clients use the host browser stream. Tailscale HTTPS is the default recommendation between devices.

Tot Chat uses Tot's backend, currently built from pinned T3 open-source server code with Tot's changes. Tot renders the conversation and composer directly in its React application, alongside the companion, Settings, agents and work area. Its authenticated browser transport uses Tot's existing backend; no second chat application is imported or framed. The regular T3 Code application remains separate. Its previous execution references are retained as history and for existing authorized work. Ordinary conversation and local attachments work independently of that connection. Keep the centered companion with localized blur and Tot's coordinated charcoal/light palette.

Tot's chat is the coordinator. Tot's client submits messages, steers active turns and renders replies through Tot's backend, using T3's proven protocol and interaction behavior. Tot observes accepted inputs for its durable harness without a second intake or dispatch. Native provider tools follow the selected runtime/approval policy. Project implementation runs in Tot-owned project threads through its bundled engine and native permissions. Tot's memory, goal ownership and verified PR/shipment cards supplement those tools. Stops, blocking decisions and uncertain deliveries retain their exact identities and gates.

Tot owns provider configuration in its own backend. Settings → Providers edits Tot's provider instances, executable paths, CLI homes and launch options independently. Existing installed CLIs and supported sign-ins may be reused on the host; regular T3 Code settings never remain a live source that overwrites Tot's choices. T3 is a code and UX reference, not the owner of Tot's settings.

Tot is a separate companion product with its own versions, releases and update lifecycle. One hosting Tot desktop app owns the continuing conversation, durable state and bundled backend; Linux, Mac and phone clients connect to that same Tot while the hosting app is running. Quitting the hosting app stops its local intake and engine. Connecting clients never start a replacement host. The user's separate T3 Code installation has its own versions and updates. Tot updates maintain compatibility with T3's supported interfaces; updating Tot does not automatically update or replace regular T3 Code, and the two products do not need matching version numbers.

Hosting is a user-selected role on supported Linux and Mac desktops, not a requirement to own a Linux machine. First launch offers Host on this computer or Connect to existing Tot. A connecting client starts no replacement host. Local hosting stays on loopback unless the owner explicitly configures private remote access and approves devices. Release downloads contain clean program code, not the operator's current conversation, account, configuration or host address. Installed app files, private host state and client pairing live separately so updates reconnect to the same instance without repeating onboarding.

## Primary experience

Act As personas are user-created specialists with one clear job, each keeping its own continuing private thread. Tot can read their work and ask bounded follow-up questions in that same thread. Their browser tools operate independently in their own tabs on the requesting device, reusing its existing sign-ins while preserving native permissions and account-action approvals. Tot should suggest a focused persona when repeated requests reveal a recurring job, reuse an existing match first and respect declined suggestions. Suggestions do not create personas or schedules; setup and saving remain user choices. Setup must look distinct from ordinary conversation, and a saved persona must appear in the command picker without reloading the app.

Tot is an installed desktop coding workbench built around one ongoing conversation across sessions and connected projects. The composer remains available while inspecting project files, changes, agent activity and native desktop previews. Phone and web connect to the same local service; embedded browsing is desktop-only. This is the user's continuing relationship with their head developer, rather than a new chat for every assignment. A user can discuss a project, assign a goal, change priorities, ask for progress, or redirect work without managing each worker conversation.

Use `/` in the composer to choose a project or add personas. Use `@` to attach apps and plugins. Multiple personas can share a request and use their own threads inside the selected project.

Users work directly in their Projects. Main Tot coordinates across projects and delegates to their existing conversations. Each project has one ongoing project chat with Tot, a Context panel for shared instructions and documents, and a Jobs view for the workers behind each accepted request. A project can start blank or use a linked folder. The project coordinator keeps its persistent thread and ownership internally, without exposing a separate bot the user has to manage. Open a read-only worker from the project’s activity or result when detail is needed. Do not add a separate inbox.

Desktop defaults to Inter for reading and navigation, with OpenMono for code and as a selectable interface font. Use regular (400) body text and medium (500) headings and emphasis. Use Tailwind neutral surfaces: #1C1C1C dark background, #E5E5E5 primary text and #A1A1A1 subtle text. Controls and containers use 8–12px corners; circles remain for avatars, status dots and native selection affordances. Use the existing free Hugeicons set for app icons; solid styles wait for licensed assets. Preserve platform-owned controls and recognizable provider logos. Keep semantic error, warning and success colors distinct, keyboard focus visible, and native Dynamic Type scaling intact.

The interface must be simple, clean, modern, and carefully designed. Show relevant work in progress without turning the primary experience into a dashboard. Use compact activity indicators and expandable details. Put project management and customization behind secondary icon controls with accessible labels.

Use the actual upstream T3 chat domain, composer, turn projection, attachments and published-visual behavior as the implementation baseline. Tot's durable memory, request ownership and orchestration sit above that baseline; this does not authorize importing T3's private database or replacing its provider runtime. Independent implementation outcomes belong in separate correctly bound ordinary project threads; related corrections continue with their existing owner rather than a permanent per-project catch-all. Keep each outcome and its completion evidence distinct.

For Tot-specific UI work, use Claude for implementation polish with exclusive file ownership and affected-surface verification. This preference is scoped to Tot, not the user's other projects. Keep chat primary, use the actual upstream T3 interactions as the baseline, and preserve the user's explicit simplifications.

Example request:

> Get the approved onboarding changes ready for review. Keep me informed and handle routine implementation problems.

Tot gathers the relevant project context, coordinates implementation and review through T3, follows up on recoverable problems, and reports the outcome with links to the work. It respects existing authorization boundaries throughout.

## Shared project work

The project bot coordinates native worker threads in their assigned checkouts. Related follow-ups stay with the worker that owns the changes. Workers return their results to the project bot, which reports progress, open decisions and delivery evidence.

### Visual direction for the Rune workspace

On iPhone, use native lists, system search and sheets. On desktop, a compact navigation rail anchors the conversation. Keep the sidebar toggle in the title bar beside the window controls whether the rail is open or closed. Give each project its own mark, a left-aligned name and a quiet selected row. In the adjacent conversation panel, show the speaker and current state in the header, distinguish user messages from bot replies, and keep the composer close to the conversation. Use the Tot orb, the project’s own icon, Inter for reading and navigation, and OpenMono for code. [Yoji’s reference screen](https://github.com/firecrawl/yoji/blob/main/docs/hero.webp)

Group active work by project. Give the task title its own line, with state and timing secondary. Reserve the strongest accent for work that needs the user. On a phone, open the project list and conversation one at a time, with the same typography and row hierarchy. Compare actual Rune captures at both sizes with the reference, including a long task title and a pending decision.

### One user and a team of agents

The workspace belongs to one user. Tot, project bots and workers share its project channels. The project and its conversation persist as workers come and go. The project bot answers project questions directly, assigns approved implementation and PR work to a worker, and steers that owner for related follow-ups. It starts another worker when a separate outcome can advance in parallel. A request to leave a PR open holds the merge while implementation continues. Implementation starts in the local checkout against development services and test data. Project bots pass that environment to the worker and preserve it through follow-ups. Production deployments, data mutations and real transactions require explicit approval for the specific operation and target. A waiting dependency belongs on the existing task. The user can explicitly choose who works on what.

The sidebar gives each project one channel and shows current tasks, owners and states across projects. Opening a task leads to its worker thread. When a worker finishes, the project bot brings the result back to the channel and the task leaves the active list.

Across paired devices, the same user can follow progress, steer workers and approve actions. Each update identifies the bot or worker responsible. The project bot manages worker assignments and the user retains control.

## Onboarding

- Detect the user's T3 installation/connection and available Codex, Claude, Grok, and Cursor integrations through supported discovery. Prefer T3's configured provider catalog; use non-destructive local installation detection where needed.
- Distinguish installed, configured, authenticated/ready, unavailable, and unknown states. Finding an executable does not establish a usable account or model.
- Ask which available provider and model should act as Tot's main orchestrator. Show choices from actual discovery rather than a hardcoded model list. Retain the choice and allow changing it later.
- Keep a Tot-owned project registry. Import existing connected local T3 repository folders and report unavailable paths individually. Add future projects directly in Tot. Infer relevant project context from the conversation.
- Reuse supported existing login flows. Do not ask users to paste credentials into chat or silently install providers.
- End in the persistent Tot conversation, with clear connection status and a useful first assignment prompt.

Persist conversation history, project knowledge, decisions, work references, and recovery state outside the model's finite context window. Resume with relevant context after compaction, process restarts, and provider-session replacement. The user should not have to start over or manage those transitions.

## Core responsibilities

- Know each connected project's purpose, architecture, priorities, constraints, and previous decisions.
- Maintain ownership of delegated goals, active assignments, blockers, and unfinished follow-ups.
- Keep accepted work visible through its project threads and their native run state: clear thread titles, current progress, blockers and unfinished next steps, without requiring the user to manage bookkeeping. Ordinary conversation still remains conversation. Scheduled routines live in Settings. Keep result and ownership records internally for conversation context and recovery.
- Select and coordinate available coding agents through T3's actual capabilities.
- Respond to worker completion, failures, and relevant development events.
- Distinguish reported progress from work supported by inspectable evidence.
- Provide concise, useful updates and escalate consequential decisions.
- Keep project context correctly scoped while understanding relationships between projects.
- Recover its goals and assignments after a restart without duplicating work.

## Architecture direction to validate

Tot does not collect product usage analytics, create analytics identifiers, or send diagnostic logs, metrics, or traces to a collector. Keep troubleshooting diagnostics on the Tot host when adapting upstream code.

- The hosting Tot desktop app owns its bundled backend lifetime and persistent knowledge, goals, assignments and recovery state. The in-app updater coordinates replacement and recovery as one product.
- Tot Chat's backend owns the ongoing conversation, native provider session and event streaming independently of normal T3 Code. Its current implementation reuses T3's server code; that source lineage does not make it the user's normal T3 instance. A connected T3 supplies supported project and worker operations.
- Tot's bundled Orchestrator V2 runs coding agents and owns project threads, workspaces and execution. A separate T3 Code installation is not required; its open-source code is a read-only engineering reference.
- Tot's workbench shows the persistent conversation alongside real project files, changes, agent activity and its own desktop browser. Browsing opens directly and is independent of projects; project-page discovery is optional. Keep Tot's own visual design while matching T3's familiar address/search, navigation, tabs and native input behavior. The composer stays available across those surfaces.
- Event-driven wake-ups resume Tot when needed; a long-lived employee does not require a model continuously generating tokens.

This is a direction, not a validated integration contract. First verify external connection/authentication, coordinator-session lifecycle, access to authorized projects, and completion delivery against the installed T3 version. Do not borrow transient credentials from another agent session or depend on undocumented private database writes.

Reference: https://github.com/pingdotgg/t3code/blob/main/docs/orchestration-v2/orchestrator-mcp-server.md

## First usable milestone

1. Research and validate the supported T3 connection, provider discovery, and coordinator lifecycle.
2. Provide polished onboarding for detected providers, orchestrator model selection, and one authorized T3 project; lead into the persistent chat screen with compact, expandable work activity.
3. Turn a bounded user assignment into real T3 work and track its identity.
4. Receive completion or failure, follow up when appropriate, and return the result in chat.
5. Retain the goal and work references across a Tot restart without launching duplicates.

Use this complete loop to guide framework and storage choices. No application stack has been selected yet.

## Product boundaries

- The user should not have to author task graphs, run experiments, or supervise every agent decision.
- Routine interaction should stay conversational; configuration is secondary.
- Begin with reliable coordination rather than a large hierarchy of simulated employee roles.
- Keep the existing approval requirements for deployment, external messages, destructive operations, and other restricted actions.
- Cross-project expansion follows a working single-project experience.

## First local implementation additions

- Tot ships with the MIT Hapstack 0.6.0 workflow bundle, pinned to its source revision. It is a workflow library, not another agent runtime. Users and workers do not need a separate installation or special skill commands. Tot reads only relevant guidance and translates it into compact outcome/scope/constraint/method/evidence briefs. Reuse compatible existing provider discovery; otherwise use explicit app-managed file context. Native plugin discovery is provider-dependent. No global installations, personal-settings rewrites, upgrades or dormant automation activation.
- Hapstack is on by default and can be disabled in secondary settings for future requests. Preserve project-over-global configuration, existing role/model preferences, repository policy and action-specific gates. Shipping playbooks do not authorize shipping, and delegation remains subject to user/repository permissions.
- Stable app-owned coordinator instructions establish Tot's role, T3 tool use, authority, knowledge scope, recovery and choice between direct work and permitted worker delegation. The current external launch API has no independent system-message field; these instructions bootstrap a compatible coordinator conversation, alongside T3's own provider-session instructions. Ordinary follow-ups send new requests and changed context; changing role/preferences refreshes the brief without creating another thread.
- A small animated Tot companion replaces the letter icon. Pebble, Loop and Drop appearances, twelve colors, a nickname and a motion toggle personalize it. Reduced-motion preferences are respected. The app icon and favicon are always the default Pebble, whichever companion is chosen.

The first implementation retains individual assignments as goals with status, results and work references. Hierarchical goals, autonomous reprioritization across projects and full PR management are later work.

## Workspace-wide chat correction

The user rejected the first prototype’s mandatory project selection and landing-page styling. Tot manages the whole authorized T3 workspace. Onboarding chooses only the main provider/model, then opens the ongoing conversation. The coordinator runs in its own neutral T3 scratch workspace, not in a user-selected repository. Every request supplies the authorized project inventory; local actions must resolve and obey the actual target repository’s instructions. Workspace goals/preferences and project-labelled knowledge are persisted separately. Older project-specific work references are preserved.

The replacement frontend must use actual shadcn/ui components in a React/Vite/Tailwind chat application. Conversation, messages, composer, compact real work and secondary controls are the primary experience, with no marketing landing-page shell. Companion color/style/name/motion choices preview immediately and persist on save. New high-resolution sculptural variants have subtle integrated eyes and visible restrained motion; reduced-motion preferences must be explicit and respected.


## Current interface refinements

Recurring routines belong to Tot's own backend, database and scheduler. The user asks Tot to create, change, pause or remove a schedule, such as a daily 9 AM overview of recent work and open tasks. Tot retains the timezone, next occurrence and run history, wakes its own conversation, and uses normal T3 tools when it needs project information or authorized project work. These routines never become T3 scheduled tasks.

Personal preferences remain optional and small: detailed replies, progress updates and additional guidance; Tot's role stays built in. Chat supports actual photos and published visual artifacts. Running-agent inspection is a separate read-only view using T3's compact thread/work-log patterns, with a clear return to the ongoing conversation. Tot speaks as a warm, confident project lead, acts on authorized requests, and checks current sources before competitor comparisons.


## Historical coordinator approach

An earlier approach proposed hosting the provider session directly in Tot's Node service with a reduced transport implementation. The current Tot Chat backend instead builds on T3's orchestration-v2 server code. The client migration preserves that working backend; it does not revive the earlier provider-runtime replacement. Preserve provider base policy, bounded developer identity separate from genuine user messages, scoped history/memory/work retrieval and distinct normal-T3 worker routes and identities.

Each instance has one user-editable personal Bot name, default Tot, stored through the existing nickname preference. This names the assistant as a Tot Bot, distinct from the user, projects and application brand. Treat the bounded single-line value as data. Apply saved names at a safe instruction-refresh boundary with a matching instruction hash, without interrupting work or replaying history. Existing messages and source IDs remain unchanged.

Source completion does not establish authenticated model readiness, acknowledged cutover or application acceptance. Installation/restart and migration activation retain their applicable approval gates. Keep unfinished outcomes and their approval evidence open until their own finish criteria are met.

## Identity and routing contract

Tot's generated instructions say who it is: the user's Tot Bot, head developer and project lead. They describe its job and its own Tot Chat thread, and they name the provider and model selected for that thread. A model change takes effect when Tot refreshes its instructions at the next idle turn. Ordinary messages get direct replies with no tool calls and never become assignments. Only accepted regular-T3 project work with a confirmed worker thread and run becomes a goal. Native MCP tools own current routing; saved legacy `tot_route` receipts remain historical evidence. Completing an outcome requires accepted worker evidence. Server-created worker notifications are labelled as coming from Tot, not the user. A durable preference stated in a steering message is saved with that exact message as its source.

## Tot runtime and project workers

Tot runs its own bundled, modified T3-derived orchestration engine. That instance owns Tot's provider settings, authentication probes, model inventory, native research subagents and conversation. Its local service boundary is part of Tot; it is separate from the regular T3 application. The persistent Tot harness adds memory, request ownership, coordination and result delivery around that engine.

Project implementation runs in Tot-owned project threads, with native execution tools and permissions. Tot keeps its own project registry; previously connected local T3 repositories are imported by folder without copying code or moving threads. Settings → Projects adds new host folders. Regular T3 remains independent and is not required for new work. Existing external task references retain their exact original environment, thread and run, and are never silently reinterpreted as Tot threads. See [execution ownership](owned-projects.md).


## Background help in Tot

Tot remains the main conversation across projects. Opening a project scopes the conversation to that project and keeps its history, instructions, and documents together. Substantial independent research and browser work uses temporary child threads in Tot's own backend. Worker results and unfinished-request checks queue into the originating conversation as notifications, scoped to their exact tasks. Each waits until Tot finishes its current reply, then Tot answers it in the conversation. Child threads run independently, so the conversation stays available for new messages. Users should not need to create, name or manage a collection of bots. Do not create or name specialist profiles for normal operation. Internal child transcripts and orchestration payloads do not appear in the main chat; Tot supplies the answer, meaningful progress and real blockers.

Each background assignment keeps its original request identity, bounded context and result evidence. A later unrelated message does not replace it; related corrections retain the same owner. Accepted child work stays unfinished until Tot reports the result or a real blocker. Tot synthesizes results in the main conversation, while the existing activity controls remain available for inspection. Ordinary replies need no delegation; project implementation retains the separate Tot project-worker route and its existing authority gates.

Efficiency is part of this contract: ordinary replies stay direct, child briefs carry only relevant context, independent project outcomes use separate authorized Tot project threads, and accepted dispatch replays reuse their durable receipts. Native completion events wake Tot without polling loops. Existing stop, approval and workspace-conflict gates remain authoritative.

## Private host and connected devices

One computer hosts Tot's durable conversation, providers, projects and work. Other devices are clients that control the same Tot. Optional built-in Tailscale gives the host a separate persistent private HTTPS address and in-app setup/recovery. Existing system Tailscale Serve connections stay supported. Connecting a client does not register an execution machine or grant local tool access; additional computers used for work require explicit execution registration and permissions. See [private networking](private-network.md).
