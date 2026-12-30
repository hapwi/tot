<p align="center">
  <img src="apps/rune/assets/tot-linux-icon.png" width="96" height="96" alt="Tot app icon">
</p>

<h1 align="center">Tot</h1>

<p align="center"><strong>One conversation for all your coding agents.</strong></p>

<p align="center">
  Tot is a local-first alternative to T3 Code with an agent engine written entirely in Blood.<br>
  Give Tot a feature to build. It coordinates Codex and Claude Code across your repositories<br>
  and brings the changes back to you for review.
</p>

<h3 align="center"><a href="https://github.com/hapwi/tot/releases/latest">Download Tot for macOS and Linux</a></h3>

<p align="center">Apple silicon · Linux x64 · Open source</p>

![Tot coordinating read-only link sharing in Field Notes and the matching update in Guidebook](docs/images/tot-conversation.png)

## One feature, two repositories

> Add shareable links to Field Notes and update the user guide in Guidebook. Keep the changes local until I’ve tried them.

Tot starts work on the app and the guide in parallel. Each agent follows its project’s instructions and works in a separate Git worktree, leaving your current edits in place.

> Actually, make the links read-only.

Say it once. Tot passes the change to both agents so the guide matches what the app does. You can keep chatting while they work or open **In flight** to see what’s happening in each repository.

![In flight shows Codex working on Field Notes and Claude Code updating Guidebook](docs/images/tot-threads.png)

## Review both changes in one place

Inspect the diffs, try the feature in the built-in browser and ask for another pass right beside the conversation. Tot reports which checks ran and what still needs your attention. When you’re ready, ask it to open a pull request in each repository.

Your projects and conversation history stay on your computer. You choose the model and can switch providers without starting a new chat. Your chosen provider processes the prompts and context you send it.

---

<p align="center">
  <strong><a href="https://github.com/hapwi/tot/releases/latest">Download the latest stable release</a></strong><br>
  macOS on Apple silicon (.dmg) &nbsp;·&nbsp; Linux x64 (.AppImage)
</p>

<p align="center">
  <a href="CHANGELOG.md">What’s new</a> ·
  <a href="https://github.com/hapwi/tot/releases">All releases</a>
</p>

## License

Tot’s code is [MIT licensed](LICENSE). Third-party code and assets retain their own terms, including the [portions adapted from T3 Code](vendor/t3/LICENSE), [Hapstack](vendor/hapstack/LICENSE) and [Linux media components](docs/linux-browser-media.md#distribution). The [screenshots](docs/images/README.md) use fictional projects.
