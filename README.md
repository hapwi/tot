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

![Tot showing the webhook retry fix alongside the conversation and test results](docs/images/tot-conversation.png)

## One bug, three repositories

> Customers are getting two receipts when a webhook times out. Can you reproduce it?

The first delivery succeeds, but the response arrives too late. The API retries with a new event ID. To the SDK, that looks like a second purchase.

> Fix the API, cover it in the SDK and show retries in the dashboard. Keep the changes local.

Tot coordinates the fix across three repositories. Codex updates the retry logic in **relay-api** and adds a regression test in **relay-sdk**. Claude Code groups attempts by event in **console-web**. Open **In flight** to follow each agent while you keep working in the same chat.

![In flight shows the API fix, dashboard update and SDK regression test running in parallel](docs/images/tot-threads.png)

## Two attempts. One receipt.

Ask Tot to replay the timeout. Inspect the diff beside the conversation, check the dashboard in the built-in browser and see which tests passed. When you’re satisfied, ask Tot to open the three pull requests.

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

Tot’s code is [MIT licensed](LICENSE). Third-party code and assets retain their own terms, including the [portions adapted from T3 Code](vendor/t3/LICENSE), [Hapstack](vendor/hapstack/LICENSE) and [Linux media components](docs/linux-browser-media.md#distribution).
