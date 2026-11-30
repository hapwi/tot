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
