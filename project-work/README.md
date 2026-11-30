# Project work

This directory contains Tot’s local workspace engine. Its name describes the code boundary. It ships inside the host, uses the host’s Store and has no separate installation or version.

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

The move preserves SQLite keys, file-object IDs, existing boards, worker identities and managed paths. The chat module retains its existing workspace exports. Host packaging includes this directory and the shared backend identity contracts. A checkout that contains older Git-linked boards continues to use its journaled filesystem integration path.
