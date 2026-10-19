# Tot Chat backend fork

Tot Chat forks the pinned T3 server and its workspace packages. `SOURCE.json` records the exact upstream commit, source archive checksum and scope. `LICENSE.upstream` retains the upstream MIT attribution. Changes to upstream source are reviewable patches under `patches/`.

`node scripts/tot-chat-build.mjs` verifies the archive, extracts it into a content-addressed build directory, applies the fork patches, installs frozen upstream dependencies without lifecycle scripts, and packages the actual T3 backend. It does not run tests, lint or typechecks, install a service, launch a provider, update a CLI, or touch normal T3.

The fork retains T3's provider catalog and selection, conversation domain, native provider sessions and event streaming. Tot adds a bounded identity instruction file and a per-thread signed tool gateway. Genuine user messages remain `message.dispatch.text`; they are not replaced by generated task prompts. The gateway routes authorized project work to the separate normal T3 environment through Tot's validated MCP connection. It must never route back into Tot Chat's own environment.

This is source integration in progress. The direct Codex adapter and existing headless upstream foundation are preserved until a supported, quiescent migration is ready. Neither is described as the completed Tot Chat fork. No new service, provider turn or migration is activated by this directory.
