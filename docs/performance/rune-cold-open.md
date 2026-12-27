# Rune cold conversation opening

## Where the wait starts

Tot 1.15.0 points to `cdaf787b8`. The startup and history source matches the baseline, `74a1a002b`. Rune starts the local host while its startup window draws. It checks the host's saved identity before starting chat requests. The Tot host listens before its separate conversation backend is ready. Main can read its stored message window from `/api/messages` at that point. Project and worker windows use `/api/agent` and depend on the conversation backend.

An uncached Main read used Rune's four-slot background queue. A test holds all four slots and verifies that the first Main history request now reaches the host through the same bounded foreground reader used by projects and workers. Main refreshes and warm revisits keep their original path.

Rune's landing code also waited for the channel catalog even when it already had history. Before the first live catalog, the saved read receipt and its exact match in the returned history can establish the unread position. Rune now uses that position if it can prove it. If the receipt is outside the window, Rune still waits for the catalog and can look farther back. A read receipt does not advance from this shortcut. There is no new transcript storage, access decision, retry, or error suppression.

## What T3 does differently

The read-only checker was at `3d99785e60dec0549679816ba77ee9d40a317519`. Its desktop backend manager can wait for a launch-specific readiness signal. The main Electron window opens when the backend is ready. Both apps therefore have a readiness step, but the T3 thread panel can seed its first view from an environment-and-thread-scoped persisted snapshot, even after a client restart. When there is no snapshot, it can request a bounded window on the established environment socket. It can fall back to HTTP and resume by sequence. Its message list virtualizes rows.

Rune keeps a recent window only in memory. It still waits for a fresh authorized read on a true first visit. The change does not adopt T3's transcript persistence, renderer, or stream protocol. This is a source comparison, not a timing comparison with an installed T3 app.

## Measurements

The isolated host benchmark spawns the actual Tot Node entry point with 5,000 synthetic messages and fresh data and configuration directories. The ten process starts returned the exact instance and the expected last 50 rows. No conversation backend was configured. The test measures host listening and requests independently of the desktop runtime.

| Host stage | Median and range |
| --- | ---: |
| Spawn to listening | 694 ms (654 to 931) |
| First identity request | 30 ms (26 to 47) |
| Channel catalog request | 7 ms (5 to 9) |
| Main history request, including decode of the response | 12 ms (9 to 21) |

The second fixture uses Rune's real HTTP client, navigation, and offscreen runtime with a loopback host returning 50 Markdown replies. It runs the same viewport and data against both builds with no delay and with a 240 ms catalog hold. The two baseline and two candidate blocks alternate. Each cell has ten completed samples per build. The fixture verifies the history is fetched, the unread marker lands at the expected position, and the saved boundary stays unchanged.

| Main first transcript frame | Baseline | Candidate |
| --- | ---: | ---: |
| 390 pt, delayed catalog | 423 ms (367 to 519) | 277 ms (249 to 327) |
| 1120 pt, delayed catalog | 504 ms (378 to 541) | 455 ms (431 to 507) |
| 390 pt, no added delay | 296 ms (268 to 403) | 265 ms (250 to 337) |
| 1120 pt, no added delay | 457 ms (412 to 506) | 466 ms (427 to 491) |

Client and runtime construction took about 30 to 33 ms at the median. The first composer frame took about 58 to 64 ms at 390 pt and 107 to 114 ms at 1120 pt. Typically the request reached the fixture about 1 ms after initialization and the fixture sent its history response about 1 to 2 ms later. In the 390 pt delayed baseline, Rune had applied history by 67 ms at the median but could not draw it before the catalog. In the candidate, the first poll to apply history can also lay out the transcript, so its timestamp is not a wire or decode measurement.

The narrow delayed case shows a clear gain. The wide, no-delay, and warm comparisons have overlapping ranges. Wide debug layout accounts for much of the remaining time. The fixture does not time GPU presentation, bundled engine startup, or a physical device. It does not establish parity with T3.

## What still needs #1589

The patch does not change server projections. The exact open #1589 head, `0a10bf74f381731a85f8935480f090dfa65354c5`, tackles the local worker timeline scan and the cases where a bounded worker page contains only work steps. Its own 18,000-item fixture measures that cost separately. Neither patch removes the wait for an uncached external worker or a genuinely unavailable backend. The held PR and its owner were left untouched.

## Reproduce

Run the host fixture from the repository root with the project's existing Node dependencies. Use the same compatible Cargo target directory for both Rune builds.

```sh
scripts/tot bench-cold /path/to/staged-host
cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib cold_open_stage_timings -- --ignored --nocapture --test-threads=1
```

The scripts print per-run JSON. For the baseline, include the same timing fixture and test module declaration on `74a1a002b` without the production changes. All inputs are synthetic. Neither command installs Tot, reads a live transcript, or starts or restarts an installed host.

## Desktop transcript layout after 1.18.0

The installed Linux app and host reported 1.18.0, source `93670bfe4`. This comparison used the same debug Rune build and 50 Markdown replies on each side, with the post-publication main `ab4081efc` as the source baseline. Four alternating blocks yielded six samples per side at each condition, using a loopback host. Each sample starts without transcript history; the first project click also drops speculative history.

| First usable transcript | Baseline median (range) | Windowed median (range) |
| --- | ---: | ---: |
| Main startup, no added delay | 294 ms (285–532) | 265 ms (246–272) |
| First project click, no added delay | 117 ms (101–160) | 104 ms (97–107) |
| Main startup, 240 ms history delay | 502 ms (473–528) | 397 ms (349–479) |
| First project click, 240 ms history delay | 419 ms (336–443) | 367 ms (338–424) |

Unshaped startup separated in this fixture. The other ranges overlap. The unshaped first click did not show a spinner on either side. With the delay, its median visible duration was 352 ms before and 313 ms after. The first frame still uses the authorized full page. The viewport only lays out the rows it needs. A visit that starts at an unread marker or restored offset keeps the original layout, which also preserves the existing earlier-page placement.

T3 Tot Checker at `5768558065` can restore an environment- and thread-scoped projection, then resume over its existing socket. That is a source comparison. The Rune measurements exclude launching the packaged app and host, a real backend, GPU presentation, and Mac or iPhone latency. They do not establish T3 parity.

Run `cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib empty_cache_open_stage_timings -- --ignored --nocapture` on both source revisions. Compare the printed `usableMs` and `loadingVisibleMs` for each condition.

## First project switch while history is already loading

Rune discarded an in-flight prefetch when the user selected that project. The request continued on its worker, but Rune ignored its reply and waited for a second read. Now a fresh read that has started can finish for the selected project. A read still queued in the background, one that is stale, or a visit that needs to check a send receipt still takes the foreground path. The eight-second deadline bounds the wait for unread placement. It does not establish that a pending history read lost its connection.

The Linux offscreen fixture clicked after the first request reached a loopback host. It gave the prefetch half of the simulated response time as a head start. The short fixture returned eight replies in 360 ms. The long fixture returned the latest 50 replies and an earlier-page cursor in 700 ms. Each side ran six times, alternating, on a shared host. The test checked the requested project's latest row, loaded row count, cursor, and bottom position. Baseline `088091704` and the fix both used debug builds.

| Click to first usable frame | Baseline median (range) | Fixed median (range) |
| --- | ---: | ---: |
| Short project | 579 ms (486–649) | 289 ms (243–315) |
| Long project | 1,393 ms (1,052–1,548) | 729 ms (676–893) |

Each baseline switch issued two history requests and each fixed switch issued one. The long case received the history that painted in 713 ms before and 356 ms after. The backend delay is simulated. These figures do not measure SQLite or device-network latency, requests with no prefetch, or GPU presentation. Warm revisits still show the cached page while a fresh read runs. The focused fixtures also check that an elapsed deadline alone does not show reconnect, an actual 503 does, and revoked access clears cached history.

Run `cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib first_switch_prefetch_timings -- --ignored --nocapture --test-threads=1` for the timing fixture.
