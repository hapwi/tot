# Integration research handoff

Checked 2026-10-17. Research starting points, not a validated external Tot connection.

## Established from T3 documentation and the live tools

T3 exposes an authenticated MCP endpoint for provider discovery, delegated agent tasks, and thread management. Its model catalog includes provider instances and their current models/capabilities. Provider-session credentials are scoped and expire; they are not a permanent credential for a separate application. The live tool surface also includes project discovery, project-bound thread launching, persistent scheduling, and PR-watch wake-ups. Inspect the installed version when implementing; public docs and the live tool surface can differ.

Primary reference: https://github.com/pingdotgg/t3code/blob/main/docs/orchestration-v2/orchestrator-mcp-server.md

An existing external-client connector is useful prior art for supported connection and permission boundaries; it is not a dependency selected for Tot:
https://github.com/marcuscastelo/t3-connector

## Research required before choosing the integration

- How does a separately installed Tot obtain supported authorization and reconnect after restart?
- Should the coordinator run as a T3-managed provider session, and how does the separate Tot UI communicate with it?
- Which discovery operations establish installation, configuration, authentication readiness, and model availability without exposing secrets?
- How do task completion, follow-up messages, interruption, and recovery behave for each provider we support?
- What persists across model context resets versus T3/provider-session restarts?
- Can supported MCP and event interfaces provide the required behavior? Compare alternatives only where a concrete missing capability justifies them.

Use current primary documentation/source for T3 and the relevant provider. Do not assume installed software is authenticated, that all providers support the same lifecycle, or that one model context can hold every project forever.

## Product research boundary

The agreed product is Tot: a persistent head developer who reports to the user through one simple ongoing chat. Research should serve onboarding, reliable delegation, durable context, and follow-through. The earlier workflow-experiment and correction-graph concepts were rejected and are not part of this project.
