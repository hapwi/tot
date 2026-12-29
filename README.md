<p align="center">
  <img src="apps/rune/assets/tot-linux-icon.png" width="88" height="88" alt="Tot app icon">
</p>

<h1 align="center">Tot</h1>

<p align="center"><strong>One conversation for all your coding agents.</strong></p>

<p align="center">
  <a href="https://github.com/hapwi/tot/releases/latest">Download for macOS or Linux</a> ·
  <a href="https://source.tanstack.com/@hapwi/tot/releases">Release notes</a> ·
  <a href="docs/desktop-install.md">Install guide</a> ·
  <a href="#run-tot-dev">Run Tot Dev</a>
</p>

Tell Tot what you want to build. It brings in the right projects, starts the work in parallel and brings the results back to the same chat. Change your mind halfway through? Send another message.

![Tot coordinating read-only link sharing in Field Notes and the matching update in Guidebook](docs/images/tot-conversation.png)

## From one request to two pull requests

> Add link sharing to Field Notes and update the guide. Keep everything local until I’ve tried it.

**Tot coordinates.** Field Notes and Guidebook each have a project lead that knows its repository. You can talk to either one directly, or stay in the main chat and let Tot coordinate both.

**Project threads do the work.** Each lead opens a thread for implementation and checks the result. Independent changes start in separate Git worktrees by default, so the edits already in your folder stay put.

**You can steer as you go.** Say “make the links read-only” and the same threads pick up the change. Open **In flight** to see who’s working, or wait for Tot to bring back the results, the checks that ran and anything still unresolved.

![The In flight panel groups a Codex thread and a Claude thread by project](docs/images/tot-threads.png)

When you’re ready, ask Tot to open a PR in each repository. You can review the changes, ask for another pass or leave them local.

## Run it on your own computer

Tot has a native [Rune desktop](apps/rune) and a single [Blood host](backend/blood). The host keeps your conversations, project history and settings together in `tot.db`. It runs your tools and coordinates agents. You choose where it runs.

- **Use the coding agents you already have.** Sign in to a supported provider such as Codex or Claude Code on the host. Your provider processes the prompts and context you send it.
- **Keep your workflow.** Work with local repositories, project instructions and [skills](docs/shared-skills.md). Inspect files, diffs and terminals from the desktop. Ask Tot to [track issues, guide a review or record a browser preview](docs/project-tools.md).
- **Pick up on another machine.** Connect your Mac to a Linux host over a [private network](docs/private-network.md). The same projects, conversations and running work follow you.

## Get started

[Download the latest stable release](https://github.com/hapwi/tot/releases/latest). On **Apple silicon Macs**, open the DMG and drag Tot into Applications. On **Linux x64**, make the AppImage executable and open it.

1. Choose **Host on this computer** or **Connect to existing Tot**.
2. Connect a provider on the host and choose a model.
3. Add a folder under **Projects**. Try “What changed here this week?” or ask Tot to start a new project.

This README shows the Blood edition in development. Check the [changelog](CHANGELOG.md) for what’s in Stable. [Moving an existing host to Blood?](scripts/UPGRADE.md) Keep your old installation and data until you’ve verified the upgrade.

## Run Tot Dev

With Blood, a C toolchain, Rust, Rune’s native dependencies and Bun installed, run these commands from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
scripts/tot deps
scripts/tot dev
```

Tot Dev opens a separate profile for this checkout. The [development guide](docs/development.md) covers tool versions, running the Mac client against Linux and targeted tests. See [how a request runs](docs/blood-rune.md) or [how projects manage threads](docs/owned-projects.md).

Development happens on [TanStack Source](https://source.tanstack.com/@hapwi/tot). GitHub hosts [desktop builds and downloads](https://github.com/hapwi/tot/releases).

## License

Tot’s code is [MIT licensed](LICENSE). Third-party code and assets retain their own terms, including the [portions adapted from T3 Code](vendor/t3/LICENSE), [Hapstack](vendor/hapstack/LICENSE) and [Linux media components](docs/linux-browser-media.md#distribution). The [screenshots](docs/images/README.md) use fictional projects.
