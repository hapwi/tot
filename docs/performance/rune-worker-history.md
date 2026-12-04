# Rune worker history and chat previews

## What differs between conversations

Rune opens Main with `/api/messages?limit=50&view=native`. Project bots and workers use recent message windows from `/api/agent`, which goes through the orchestration MCP projection and builds a timeline index before returning a bounded page. Native project-bot roots have a separate delivery-ordered view. Worker cursors, access checks, action controls, and chronological projection are unchanged. Rune keeps recent reading windows in memory and warms the first few project-bot roots, but did not warm workers. The web client's parallel HTTP/WebSocket worker startup is a separate path.

The selected running worker had 20 persisted message rows among 126 timeline items when inspected. That establishes that history existed at inspection time, not what the client received when the screenshot was taken. A synthetic delayed read reproduced the original pane with only Working. The rendering bug also affected a successfully loaded window with no displayable messages. Rune now distinguishes loading, refreshing previously shown history, empty history, and errors from the worker's run status. An explicit access or identity failure discards the window's private history and previews.

A saturated fixture held Rune's four shared background slots. The old history job did not start in the 75 ms observation window. The foreground worker job returned with all four slots still held. Only two foreground worker reads can be outstanding per window. Navigation keeps only the newest queued read and discards superseded results. A visible worker reply that is already streaming uses the same short refresh cadence as a streaming project reply. The regular refresh remains the reconnect fallback. Older pages are kept when they join the latest window. A disjoint window supplies a new paging cursor instead of displaying a gap as continuous history.

A separate in-memory SQLite fixture compared individual payload reads with a batched query using the same message IDs, cursor positions, and decoded output. The 126-row case did not get faster. The 10,000-row case had overlapping ranges and was dominated by the timeline index. This does not measure the production MCP service or rule out host-side stalls. There is no backend query change in this patch.

## Desktop images and rendering

The T3 reference keeps stable source URLs, uses browser image loading, marks an already-complete image on mount, and retries against the exact source. Rune previously removed decoded images outside the selected conversation. Switching conversations discarded the previews even when the transcript was already in memory. It also loaded image-rich Markdown outside the memo path used by plain replies.

Rune now retains decoded, sized-down previews in the authenticated window, without a disk cache. Attachments are keyed by their full recorded identity, including their thread/message source when supplied. The cache retains at most 64 entries and 24 MiB of decoded attachments, plus at most 64 entries and 64 MiB of inline preview pixels. Inline paths may point to editable files, so they expire after 30 seconds. Failed loads retry after 10 seconds. No remote Markdown URL is fetched by this path. Only the open conversation schedules preview work. Sent attachment tiles reserve the same space before and after decoding. Inline Markdown still uses intrinsic image size and can move when an unknown image first loads or expires.

The loopback desktop fixture loads six distinct thumbnails, two each in Main, a project bot, and a worker. It asserts exact source identity, the same tile bounds before and after decoding, and zero additional image requests on the second visit to each pane.

## Linux observations and verification

Passive process sampling used four 2-second windows while the installed app stayed running. The Rune UI thread used 31.5–39% of one logical core. The host's Node main thread was bursty and spent up to 872 ms runnable but not scheduled during one window. Other builds were running. Those numbers cannot identify the cause of a particular freeze, and the installed app was not changed to get an after trace.

The offscreen Rune fixture forced 60 rebuilds of a 14-reply image-rich Markdown panel per trial. It alternated old and new construction, discarded the warmup pair, and checked image-alt output and the number of Markdown builds. Median CPU frame time went from **7.13 ms to 3.61 ms**, ranges **6.46–7.86 ms** and **3.30–5.69 ms** across five runs per side. Memoization removed 840 repeated Markdown builds per trial. This measures only the rendered panel in the debug test executable, not network, GPU presentation, or the installed desktop.

Run the focused checks from the checkout:

```sh
cargo test --offline --manifest-path apps/rune/Cargo.toml --lib worker_history -- --test-threads=1
cargo test --offline --manifest-path apps/rune/Cargo.toml --lib chat_previews -- --test-threads=1
cargo test --offline --manifest-path apps/rune/Cargo.toml --lib agent_chat_shows_inline_images_using_the_exact_host_message
cargo test --offline --manifest-path apps/rune/Cargo.toml --lib image_markdown_frame_fixture -- --ignored --nocapture
```

`TOT_WORKER_SNAP_DIR` can point to a new directory for the ignored `worker_history_fixture_snapshots` test. It renders synthetic loading and loaded worker panes at 1420×823 and 1050×734. No app restart, live thread navigation, or production write is needed to run these checks.
