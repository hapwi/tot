# Tot product brief

## Role

Tot is an employee who reports to the user: their main project lead and head developer. The user delegates outcomes to Tot. Tot handles planning, assigning work, tracking progress, and following through. It brings the user decisions that actually require their judgment.

Tot is installed separately from T3 Code and builds on top of its Orchestrator V2. T3 remains the place where worker agents run and where users can inspect detailed development work.

## Primary experience

The main screen is one ongoing conversation with Tot across sessions and connected projects. This is the user's continuing relationship with their head developer, rather than a new chat for every assignment. A user can discuss a project, assign a goal, change priorities, ask for progress, or redirect work without managing each worker conversation.

The interface must be simple, clean, modern, and carefully designed. Show relevant work in progress without turning the primary experience into a dashboard. Use compact activity indicators and expandable details. Put project management and customization behind secondary icon controls with accessible labels.

Example request:

> Get the approved onboarding changes ready for review. Keep me informed and handle routine implementation problems.

Tot gathers the relevant project context, coordinates implementation and review through T3, follows up on recoverable problems, and reports the outcome with links to the work. It respects existing authorization boundaries throughout.

## Onboarding

- Detect the user's T3 installation/connection and available Codex, Claude, Grok, and Cursor integrations through supported discovery. Prefer T3's configured provider catalog; use non-destructive local installation detection where needed.
- Distinguish installed, configured, authenticated/ready, unavailable, and unknown states. Finding an executable does not establish a usable account or model.
- Ask which available provider and model should act as Tot's main orchestrator. Show choices from actual discovery rather than a hardcoded model list. Retain the choice and allow changing it later.
- Let the user select which T3 projects Tot should know and work on.
- Reuse supported existing login flows. Do not ask users to paste credentials into chat or silently install providers.
- End in the persistent Tot conversation, with clear connection status and a useful first assignment prompt.

Persist conversation history, project knowledge, decisions, work references, and recovery state outside the model's finite context window. Resume with relevant context after compaction, process restarts, and provider-session replacement. The user should not have to start over or manage those transitions.

## Core responsibilities

- Know each connected project's purpose, architecture, priorities, constraints, and previous decisions.
- Maintain ownership of delegated goals, active assignments, blockers, and unfinished follow-ups.
- Select and coordinate available coding agents through T3's actual capabilities.
- Respond to worker completion, failures, and relevant development events.
- Distinguish reported progress from work supported by inspectable evidence.
- Provide concise, useful updates and escalate consequential decisions.
- Keep project context correctly scoped while understanding relationships between projects.
- Recover its goals and assignments after a restart without duplicating work.

## Architecture direction to validate

- A separately installed Tot companion service owns persistent knowledge, goals, assignments, and recovery state.
- A T3-managed coordinator runs Tot's reasoning and uses supported orchestration operations.
- T3 runs coding agents and owns their threads, workspaces, and execution lifecycle.
- Tot's chat interface shows the conversation and compact activity, with links to T3 details.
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
