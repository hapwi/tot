# T3 tool coverage in Tot

Compared the MCP tool declarations in T3 Tot Checker at `856c84e4b1` with Tot’s bundled backend and project gateway. T3 declares 83 tool names across 15 toolkits. Tot initially shared 61 of those backend declarations. A declaration counts the server handler once. The tools advertised to a particular model depend on its session, role, provider, device and grants.

The discovery comparison also covers `McpToolExposure.ts` at T3 Code revision `405b83f1418ada395569509b3d6144036ff4c358`. Tot keeps role-specific routing visible and limits search replies to fit a small provider response. The historical tool counts above use the original snapshot.

| T3 surface | Tot behavior |
| --- | --- |
| Project registration, thread execution, worker delegation, scheduling, attachments, worktrees, environment preferences, device inspection, previews, HTML and PRs | Tot bundles native tools in these families. The main chat uses contract-bound project tools, private delegation and Tot-owned routines. Bulk PR linking and unlinking by state use the existing thread permission checks. |
| Issues | The eight issue commands use local Tot Tasks. The coordinator can file, comment, change filing status and associate threads. Live project workers can search and read their project's issues. External trackers have separate records. |
| Queue, pending questions and context transfer | The signed project gateway presents `t3_queue`, `t3_pending_request` and `t3_thread_transfer` for the twelve underlying operations when the complete groups are available. Calls retain the native handler’s authorization, thread and run. Individual names remain callable. The gateway accepts its own environment ID. |
| Browser actions and themes | `tot_browser_act` operates on Tot’s bound browser and can combine an action with observation. `tot_ui_theme` edits Tot’s live interface. Their input formats and effects differ from T3’s `preview_act`, `t3_theme_read` and `t3_theme_set`. |
| Linked environments | `tot_hosts` lists paired Tot hosts. Tot’s pairing and removal flows use Tot host identities. T3’s three `t3_environment_link*` / `t3_environment_unlink` calls have a different pairing contract. |
| Background waits and mid-turn messages | Tot retains accepted children and receives their completion notifications. Workers have a scoped report channel. T3’s provider-specific `t3_background_wait` and verbatim `send_to_user` have no exact Tot gateway equivalent. |
| Deferred tool discovery | T3 Code supports dynamic exposure and a search/call proxy. Tot uses native deferred namespaces on Codex and a fixed search/call pair on its Claude and HTTP MCP bridges. The bridges recheck the conversation's grants at call time. The project gateway retains its existing credential-scoped protocol. |

The comparison describes available implementations. It does not establish that every provider can execute each action, or that latency improves by the same amount on every host. The focused checks exercise catalog refresh, routing, active-session checks, promotion of a queued message to steering, issue filing and both PR batch operations.
