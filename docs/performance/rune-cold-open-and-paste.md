# Rune cold conversation opens and pasted previews

Rune can display an in-memory conversation immediately on a warm switch. A cold project click waits for an authorized `/api/agent` history page. The Tot host already negotiates gzip for JSON, but Rune had not requested it on this path. Rune now requests gzip and still accepts identity responses. The same JSON reaches the same page decoder, after the existing status and host-instance checks. The history window, cursors, authorization and live feed are unchanged.

A pasted draft previously showed a placeholder until its upload finished and Rune downloaded the PNG back from the host. Rune now decodes a bounded thumbnail from the staged bytes while the original uploads. Upload acknowledgement still gates sending, and the same bytes are used on retry. Files without a local thumbnail keep the previous preview path.

The supplied T3 transfer chart motivates separating encoded wire bytes from decoded JSON and actual first readable text. Its measurements are not Tot measurements. In the read-only T3 Tot Checker at `fc22f5ffed`, the server supports compressed HTTP and WebSocket transport, and the wire projection omits tool results. The composer stages local files and their thumbnails during preparation. Tot reuses its own HTTP negotiation and local Rune decoder without adopting the reference's projection or changing uploaded PNGs.

## Paired fixture results

Linux debug Rune, five interleaved samples per side, with production Rune navigation, layout, paste, and upload code and an isolated loopback fixture. The baseline source was `039cbc0187ac86c4f2d5efaf457473751370785b` plus the timing harness. Values are median [minimum, maximum] in milliseconds unless otherwise noted. Every sample checked the final visible reply, exact row order and an older cursor, or the visible thumbnail and byte-identical upload.

| Click to readable reply | Baseline | Candidate | HTTP body bytes |
| --- | ---: | ---: | ---: |
| 50 shorter Markdown replies, 1 MB/s downstream | 177 [162, 192] | 179 [161, 199] | 45,196 → 4,411 |
| 50 heavier Markdown replies, 1 MB/s downstream | 708 [707, 750] | 492 [453, 605] | 192,555 → 22,813 |
| Same heavier page, unshaped loopback | 497 [452, 538] | 482 [440, 490] | 192,555 → 22,813 |

The fixture serves the recent 50-row window of a modeled 1,800-row conversation. The heavier shaped response took 196 [196, 196] ms to finish writing before and 58 [56, 72] ms after, including fixture compression. The shorter page's transfer got smaller, but its click-to-readable ranges overlap. The unshaped ranges overlap too. The typed JSON parse and presentation probe ran 11 times per sample outside the click timing. Median probe times for the shaped cases were 635 → 631 µs for the shorter page and 1,547 → 1,447 µs for the heavier one. Decoded JSON sizes are unchanged and probe ranges overlap. Compression fixes transfer cost, not the remaining client-side time after the body finishes. A separate HTTP smoke check exercised the host's actual response helper with identity, gzip, and `gzip;q=0`, then compared decoded bytes.

| Clipboard paste to visible thumbnail | Baseline | Candidate |
| --- | ---: | ---: |
| 800 × 600 PNG, 1,649,261 bytes | 536 [494, 549] | 138 [120, 141] |
| 1920 × 1200 PNG, 7,914,498 bytes | 875 [828, 940] | 478 [430, 532] |

The attachment fixture adds 300 ms to upload acknowledgement. Each baseline ran one thumbnail GET after upload. The candidate ran none. Its smaller PNG was visible before the acknowledgement in all five runs. Decoding the larger PNG took longer than acknowledgement on this debug build, but it no longer waited for the server copy. The separate held-upload regression verifies local preview, visible upload failure, retry and original PNG bytes.

The transfer fixture throttles outgoing body chunks at the application layer. Wire counts exclude headers and network framing. The measurements exclude GPU presentation, native clipboard acquisition before Rune receives the PNG, Tot host/backend boot and projection, and a real relay or installed device. They do not establish a local cold-start speedup or T3 parity.

## Reproduce

Run these against the candidate and against the baseline with the same timing fixture and thumbnail test key, without the production changes. Use the same compatible Cargo target and alternate the two test executables. Each invocation emits one sample per condition.

```sh
cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib cold_project_transfer_timings -- --ignored --nocapture --test-threads=1
cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib composer_paste_preview_timings -- --ignored --nocapture --test-threads=1
```
