# Developing Tot

Read the [product brief](product-brief.md), [project ownership](owned-projects.md), and [T3 source baseline](t3-chat-baseline.md). The [Blood host](../backend/blood) owns conversation, project execution and background work. The Rune window lives in [apps/rune](../apps/rune). External thread references retain their original identities.

## Parallel development

[TanStack Source](https://source.tanstack.com/@hapwi/tot) is the canonical repository. Push feature branches there and open pull requests against `main`.

Keep the primary checkout on `main`. For each independent PR, choose **New worktree** in T3 Code with **From main (remote)** and **Start from remote** enabled. From the command line, run `git fetch origin` and then `git worktree add --no-track -b my-change ../tot-my-change origin/main` with a unique branch and path. Continue related work in the same checkout. For a stacked PR, start from its parent branch.

Push the topic branch and open a PR. Refresh the base before merging and resolve any conflicts in the PR worktree. After merge, fetch again and run `git merge --ff-only origin/main` in the clean, idle primary checkout on `main`. If local sync is blocked, preserve that checkout. New work can still start from the fetched remote branch.

## Run Tot Dev

Use **Blood 0.0.25** and a C toolchain for the host, Rust and Rune's native libraries for the window, and **Bun 1.5.0** for document viewers and packaging. Tot's Blood manifests pin `toolchain: "0.0.25"`, so installing `0.0.25` side-by-side (`blood toolchain install 0.0.25`) dispatches automatically without changing your global default. Tot's host and desktop do not need Node.js. A provider CLI may have its own runtime requirements.

```sh
bun install --frozen-lockfile --ignore-scripts
scripts/tot deps
scripts/tot dev
```

`bun run dev` and `vp run dev` call the same Blood launcher. Work from your current checkout, including local edits. Tot Dev starts a loopback host, opens Rune and keeps projects, threads and browser data in a private profile for this checkout. The terminal prints its location. Closing the local window stops its host. A second launch cannot take over the same profile.

The launcher builds edits in the background. A failed build leaves the working session open. A successful build waits for active work and terminals to finish before reopening on the same profile. `scripts/tot desktop-dev` runs once without watching. `scripts/tot desktop-dev --check` verifies startup without opening a window, in a disposable profile. None of these commands installs or restarts a production service.

For a Linux host and Mac window, use the same revision on both machines. On Linux, run `scripts/tot desktop-dev --host-only --mac mac` with the Mac's SSH alias. On the Mac, run the printed `scripts/tot desktop-dev --connect PORT INSTANCE_ID` command. The client checks the loopback tunnel's instance and revision. The Mac skips the host and viewer builds. Closing its window leaves the Linux dev host running until you stop the Linux command.

![Tot Dev’s red orb and developer profile](images/tot-dev.png)

## Host, tests and evaluation

```sh
scripts/tot deps                      # prepare locked Blood packages and SQLite
scripts/tot start                     # host only, default port 4317
scripts/tot chat status
scripts/tot suite workspace           # project registration, access and handoff
scripts/tot suite milestone           # first turn, execution, recovery and migration
scripts/tot suite harness             # provider, network, delivery and agent integration
scripts/tot suite host                # both Blood suites with one fixture build
scripts/tot eval --list
scripts/tot eval                      # offline cases with the compiled host
bun run test:client                   # desktop package and client contracts
bun run build                         # PDF and Office viewer assets
scripts/tot check-host                # clean checkout and matching viewers required
```

For host-only development, `scripts/tot start --watch` restarts on host source changes. Its default data path is `~/.local/share/tot-blood-dev`. See [host settings](../.env.example), [development and packaging](blood-rune.md), [test coverage](blood-parity.md) and the separate [iOS client](../apps/native/README.md).

## Distribution

Use GitHub Actions for release builds, signing and distribution. Local checks and Tot Dev use separate outputs. See the [release policy](release-policy.md), [build storage](build-storage.md) and [repository sync](../scripts/github-mirror/README.md).

Keep the product and third-party license notices in desktop packages, including `Tot-LICENSE.txt`, `T3-LICENSE.txt`, `Rune-NOTICES.txt` and the host and dependency notices. Check distribution rights for the exact package and platform, including [Linux browser media](linux-browser-media.md#distribution).
