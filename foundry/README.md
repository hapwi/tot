# Foundry

Foundry is Tot’s local project workspace engine. Its source lives in the top-level `foundry/` directory and ships with the Tot host. The files here share the host’s SQLite store.

| Responsibility | Entry point |
| --- | --- |
| Assignments, ownership, proposals and integration | `workspace.ts` |
| Immutable file objects, snapshots, materialization and patch export | `snapshots.ts` |
| Completed-handoff queue, development folder and user approval | `preview.ts` |
| Project command discovery and isolated services | `commands.ts`, `processes.ts`, `preview-runner.cjs` |
| Grouping, test receipts and PR/release provenance | `groups.ts` |
| Sandboxed checks, remote-base checks and private Git preparation | `checks.ts`, `publication.ts` |
| Worker action dispatch | `actions.ts` |

The host authenticates requests and supplies the workspace, project, thread and run identities. The bundled backend owns native worker delegation, provider sandboxes and credential issuance. The web app owns selection, server controls and the approval interaction. Keep those adapters with their callers.

The source directory name is independent of SQLite keys, file-object IDs, boards, worker identities and on-disk workspace paths. Existing callers keep the `tot_shared_work` and `tot_project_preview` tools, the `/api/project-work/preview` route and the chat module’s workspace exports. Host packaging includes this directory and the shared backend identity contracts. A checkout that contains older Git-linked boards continues to use its journaled filesystem integration path.

## Compact Shared Work replies

Pass `format: "compact"` on new `tot_shared_work` calls and parse the JSON in the single MCP text block. Compact replies do not repeat the result in `structuredContent`. Omitting `format` or passing `format: "legacy"` keeps both representations and the recent discussion attached to legacy replies. The host requires explicit opt-in because existing integrations can depend on either representation. Error text remains plain text. Check `isError` before parsing JSON.

- **File reads.** On a managed board, compact `inspect` and `read` with a path return metadata by default. Pass `offset` or `length` to request `data` with `encoding: "base64"`. Offsets are zero-based byte offsets into the file, not character positions or positions in the base64 text. If you specify only `length`, the range starts at zero. If you specify only `offset`, the range is up to 16 KiB. The maximum length is 192 KiB. Continue at `nextOffset` until `eof` is true. Pin the observed `blob` from `inspect` or the selected `version` from `read` as the next call's `version`. Reinspect if the working file changed. A null file version means absent, not an empty file. To recover the full proposal history, call `read` with `format: "legacy"`, the assignment `id`, and the file `path`. Linked worktrees keep their current file-read behavior.
- **Board status.** Pass `sinceRevision` from your last full `status` for the same managed board. A match returns `revision`, `snapshot`, and `unchanged: true`. Omit `sinceRevision` if you need the full board, including assignment and review details. `assign` still returns the full board after dispatch.
- **Peer discussion.** Start with a compact `discussion` call and `after: 0`. Use `nextAfter` for the next page and keep paging while `hasMore` is true. On other compact actions, include `after` only when you want a page of new messages. Those replies put new messages, if any, in `workspaceMessages` and the cursor and pagination flag in `workspaceDiscussion`. A `discuss` reply acknowledges the post. If the post is beyond the requested page, continue paging to see it. A direct `discussion` reply has only its own page. Explicit forward paging on `discussion` also works in legacy format. For backward history, use the existing `before` cursor without `after`.

Save the discussion cursor after you process its page. An empty page returns the same `nextAfter`. The host does not advance a cursor on your behalf. If you miss a reply, retry from the last cursor you saved. If you lose the cursor, restart with `after: 0` and expect repeats. Use cursors only on the workspace that issued them.

## Recover a publication after the default branch moves

The project bot owns publication recovery. It uses `tot_foundry_review list` to find the exact existing group, then reconciles and checks it in the same workspace. Once the user asks to ship in chat, `open-pr` prepares or reuses the checked tree, commits and pushes its exact branch, and opens a verified GitHub pull request. It does not require a Workspace click, a writable shell or another worker. Review requests and holds are still respected. Opening a PR does not merge, tag or deploy.

The owner of a finished managed workspace can also recover a group without a writable shell or a new worker. Read `publication-status`, then call `reconcile-publication` with the group, its exact snapshot, the board revision and the new token. If the release worker already has an exact reviewed fork, pass the original workspace for reconciliation. The resulting group belongs to the release worker’s workspace. Clean edits carry forward, including non-overlapping edits to the same text file. If a file conflicts, repeat with its `path` to read the base, current and reviewed versions. Pass `resolutions` keyed by the conflicted paths with `take-current`, `take-reviewed` `{ "text": "resolved contents" }`, or `{ "find": "unique passage in current", "replace": "resolved passage" }` for a targeted edit to a long file.

Foundry preserves the original group, including its checks and approval history. Run relevant checks on the new group and use `update-preview` with that group instead of assignment IDs to show the exact new selection. Then use the existing approval and publication flow. A further remote change requires a new reconciliation. Reconciliation never writes project files in the registered checkout, commits, pushes or carries over an approval.
