# Hapstack in project workers

When enabled, Tot’s worker gateway pins the bundled or app-managed Hapstack version to the accepted task. The first worker message supplies its exact entry path and commit, asks the worker to read hap-mode and the runtime contract, and applies the appropriate playbook. Project `.agent-workflow/hapstack.md` takes precedence over operator defaults. Missing configuration retains documented defaults.

Accepted follow-ups keep the same pin and include a compact engineering reminder instead of repeating the full setup. The worker names the workflow it actually applied in progress or the result. A dispatch receipt proves that guidance was delivered, not that an unobserved model step occurred. Ordinary conversation/status needs no workflow. Turning Hapstack off sends the explicit OFF policy on the next relevant dispatch; it does not remove provider-native tools or authorize extra agents, reviews or checks.

Native apps, plugins and web tools remain provider capabilities. Workers should discover and prefer those available capabilities before recreating them or requesting browser login. Repository rules, user scope, checks and action-specific permissions take precedence over workflow recipes. Native Tot workers retain authorized delivery behavior; external workers retain their existing handoff boundaries.

Focused integration checks cover initial dispatch, retained pins after reconstruction, changed pins, OFF behavior and native launch/send contracts. They do not establish that every provider successfully authenticated to every service.

## Engineering references

The read-only T3 reference at [`c82e1ba515c88922306a92a42c5ff1b0f686205f`](https://github.com/pingdotgg/t3code/tree/c82e1ba515c88922306a92a42c5ff1b0f686205f) separates shared Codex configuration from auth overlays and preserves Claude configuration without changing HOME/keychain identity. Those distinctions support using existing provider tools rather than introducing another runtime.

Synara at [`12faafc6bd53ba797708a698dd1936f9167a0ab8`](https://github.com/Emanuele-web04/synara/tree/12faafc6bd53ba797708a698dd1936f9167a0ab8) still resolves Claude skills from the current installed-plugin registry and canonical cache paths, avoiding stale cache versions. Its MCP connectors use the application secret store and publish eligible registrations through session-scoped gateway credentials. Tot retains provider-owned account identity and explicit connection grants. No Synara code or dependency was imported.
