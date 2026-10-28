> Historical coordination record. Tot now owns `backend/`; the vendor chat source and patches referenced below were retired. Current `AGENTS.md` governs development and validation.

# Parallel implementation checkpoint

This checkpoint preserves interrupted source. It is not a working release and must not be installed or shipped. Alpha.7 and PR #9 remain the last verified shipment. Original checkpoints `83dca30ab3e39b1c7fe7198fc06819758f05a120` and `ddb400d5` remain preserved.

The active root owner is `mcp:20bef0ae-73e5-4f3a-9622-07691e36db66`. The old `mcp:ae1c22c3-5a47-4c32-b438-86ba6eb5421c` stays interrupted. Claude stays cancelled. Separate implementation owners will be launched by the coordinator, not this thread.

## Suggested ownership

- UI/task experience owns `web/src/**`, `vendor/tot-chat/web/**`, `vendor/tot-chat/web-client.patch`, `src/shared/persistent-conversation.ts`, and UI-specific new tests. Finish the current single-conversation guards, including hidden commands, keyboard shortcuts and draft routes. Preserve composer input, task/worker inspection, tabs, mobile geometry, streaming and drafts. Do not replace the saved coordinator session. Keep compiler, lint, format and dependency configuration with the root owner.
- Durable autonomy/default coordination owns new wake/schedule/continuation modules and tests, `src/ordered-work.ts`, `src/project-routing.ts`, `src/coordinator.md`, and any required narrow runtime integration edits. Preserve canonical task identity, explicit approval/stop gates, serialized checkout writers and reviewable outcomes. Coordinate changes to `src/engine.ts`, `src/chat/coordinator.ts`, `src/provider/coordinator.ts` and `src/server.ts` with the root owner before editing. Related follow-ups must route to their existing focused owner; independent outcomes may use separate correctly bound ordinary T3 threads under user authority.
- Root owns TypeScript migration of the remaining runtime/provider/desktop/tooling/test files, shared persistent-record and transport types, package and check configuration, build/install scripts, final integration, React Doctor 100, full agreed tooling, shipping and Linux installation. Root will integrate and type-check the owners' final commits rather than implement their features concurrently.

All owners start from this local commit in native isolated worktrees selected by the coordinator. Do not install, publish, merge into the root branch, upgrade unrelated packages, launch more agents, or resume held work. Send exact commits, affected files and actual verification to the coordinator. Keep source state separate from installed runtime state.

## Current evidence and limitations

- Source backup, original diff, untracked inventory and durable plan v18 are in the root's ignored `out/adoption-sol/` directory. Worktrees do not receive those artifacts.
- Four focused persistent-conversation policy tests pass. Native menus, keybindings, route guards, RPC enforcement and installation have not yet been built or exercised after these changes.
- The initial strict diagnostic baseline contained 6,380 errors. Interrupted inference inserted duplicate imports, incorrect annotations and missing class fields. Root removed the stale annotations, applied a bounded inference pass and began explicit persistent-record types. The port remains incomplete. Bare declared class fields are temporary migration work, not proof of useful finished types.
- Root's next diagnostic pass must check the entire maintained source. Existing generated `out` archives are not maintained application code. App-owned code inside `vendor/tot-chat` is maintained and must receive relevant coverage.
- The migration rename script may have changed substrings inside runtime asset/config paths. Inspect and repair paths such as `connection.tson` and JavaScript URLs. Preserve packaged JavaScript output and browser classic-script behavior.
- New backend browser policy is patch `0012-persistent-browser-conversation.patch`; backend and web packaging copy the same `src/shared/persistent-conversation.ts` policy and hash it into the artifact identity. Its browser restrictions must preserve native queue/input controls.
- README edits are held and excluded. Existing artwork, native iPhone/Mac work, isolated dev work and reference checkouts remain untouched. Physical iPhone/Mac coverage is unavailable here.

The user authorized final shipment and Linux installation only after the complete non-held scope, real React Doctor 100 and agreed checks pass. A checkpoint commit provides no release evidence.
