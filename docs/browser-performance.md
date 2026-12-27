# Browser performance

Tot keeps the page and login profile on the requesting desktop. Its bundled backend executes the
supported browser operations; regular T3 is not part of this browser path.

See [harness efficiency evidence](harness-efficiency.md) for request ownership, discovery
caching, measured tool counts and opt-in timing outside the browser path.

## Fewer observation turns

`tot_browser_act` combines one grounded action, an optional semantic wait, and a snapshot. It
accepts supported click, type, press, hover, select, scroll and navigate inputs. For example, using
a locator from the current snapshot:

```json
{
  "action": { "kind": "click", "input": { "locator": "aria-ref=e42" } },
  "wait": { "text": "Signed in", "timeoutMs": 5000 },
  "observation": { "includeImage": false }
}
```

Device/tab resolution happens once; authority and routing are checked before every operation.
Navigation defaults to `domContentLoaded`, with explicit readiness preserved. Semantic waits are
bounded at 30 seconds. Results separate action, wait and observation outcomes. Observation failure
never replays a successful action; an unknown timeout outcome never proves cancellation.

### Rune and Chromium use different controls

Rune uses the operating system's WebKit and a fixed set of top-level page operations. For
`press`, it supports only `{"key":"Enter"}` on the focused, unobscured control. Use `type`
with a fresh field reference to focus it first. Enter can activate a permitted control or
submit a standard form. Outside a form, an editable field gets synthetic Enter events.
Sites that require trusted events or user activation may ignore them. Use a semantic wait or
snapshot to check the result. Other keys, modifier chords, hover, drag, general script
evaluation and private frame inspection are not part of Rune's page operations. A rejected
command on this route does not fall back to Chromium.

The [T3 reference](https://github.com/pingdotgg/t3code/tree/31d0c2fb51/apps/server/src/preview)
uses Playwright keyboard input and CDP-backed page inspection. Its Electron guest translates
input for the target web contents, and its server serializes control handoffs. Tot's
Chromium routes already use Playwright input. [Hermes at the comparison pin](https://github.com/NousResearch/hermes-agent/blob/d7de0f8f4254c5f42598b1a7d96378379e64c11b/tools/browser_use_cli.py)
uses a session-scoped `browser_exec` with tab helpers, screenshots and CDP inspection. Its
browser provider or local engine determines capabilities, and a copied browser profile is
not a claim on a particular live Tot tab. Rune keeps its bounded observation and action
protocol. Device selection, tab ownership and the fresh snapshot required after user handback
still apply.

Rune snapshots include H.264/AAC support for ordinary MP4 and Media Source Extensions, plus
playback state for up to four visible top-level video elements. They do not read media URLs,
streams or frames. Compare `currentTime` across observations to check playback. A single
pause or empty video list does not identify a site or codec failure. The
[Linux AppImage media check](desktop-install.md#linux-display-and-media) tests the reference
system components separately.

Queued Rune page input is revoked on takeover, tab reassignment or connection loss before
WebKit receives it. A handback does not revive queued input. This does not cancel navigation
or an operation already dispatched into WebKit.

Text-only snapshots skip PNG capture/transfer while retaining masking and references. Image/save
requests retain real captures. Other capture consumers keep their defaults. Invisible desktop
cursor pacing and optional post-action favicon lookups no longer delay actions. This is a focused
patch to the pinned backend, not an upstream upgrade.

## One reattach

A compound action pins its tab once. If that desktop tab is detached and Tot still knows its
local page id, the host asks that same computer to reconnect the debugger for up to 15 seconds.
The request carries no URL, so it does not open a blank page, reload the page, or move the tab.
One reconnect is in flight per tab. A missing local page id fails immediately. A channel, runtime,
or tab change during the wait aborts before the action. A disconnect after a successful action
does not replay it.

## Child browser route

A child starts unresolved until a deliberate host or device route is known. It may adopt the
parent thread's current route, or the single saved request that owns that child, and then that
choice stays put. A later change of the parent's computer does not move the child. An explicit
host binding stays on the host. `disconnected:` is an error and does not fall back to the host
browser. A missing route is not stored as a host binding.

## Omission and literal checks

Page text and the accessibility tree are still capped. The omitted note reports how many
characters were kept against the original character and byte counts, including text removed
before the model-facing cap. Cutting the tree prefers a line boundary so a ref token is not
split; refs in the kept text stay current, and omitted tree text was not registered. Unread or
cross-origin frames are reported as unknown. They are not evidence that something is absent.

`confirm` accepts at most eight literal strings, each 1–120 characters. The check runs on the
scanned text and tree before truncation and also on a snapshot with no action. Each hit is
`found` or `not-found-in-scanned-text`. A miss is only a miss in the scanned text. The check
does not run JavaScript, click, or return image bytes.

The compound result keeps one copy of the accessibility tree, keeps a distinct truncation
warning, and keeps text blocks within 20,000 bytes. Screenshots stay opt-in.

## Persistent transport

The backend's browser pipes connect to the host over a WebSocket; native desktops use a second
persistent WebSocket to that host. CDP commands/replies no longer need per-message HTTP posts or
sequential 64-event uploads. Initial authentication issues a path-bound, single-use upgrade ticket
valid for 30 seconds. Tickets travel in the WebSocket subprotocol, never a URL. Grants are checked
again at upgrade; connections close on device revocation or expiry.

Channels have byte limits, backpressure and heartbeats. Reconnects invalidate old sessions/compound
targets and discard late replies without replaying commands. Physical pages and child-tab ownership
are retained. Local profiles, human-input guards and device-local file selection remain unchanged.
Older clients retain their HTTP stream, and new desktops use it when an older host does not
advertise WebSocket support. Host and desktop both need the new version for the complete fast path;
the new backend launcher and host ship together.

## Measuring

Set these opt-in variables on the relevant development process:

| Variable | Process | Metadata |
| --- | --- | --- |
| `TOT_BROWSER_PERFORMANCE=1` | Tot host | Verification/action/wait/observation/compound durations and outcome |
| `TOT_BROWSER_TIMING=1` | Host, desktop and backend launcher | Message/byte counts, queue high-water, socket write completion and CDP execution durations |
| `TOT_BROWSER_CAPTURE_TIMING=1` | Bundled backend | Capture phases, screenshot counts and image bytes |

No page contents, URLs, screenshots, cookies or credentials are logged. Socket write completion is
not remote acknowledgement. Capture phases overlap; their aggregate records are not correlated traces.

Controlled checks demonstrate two model tool boundaries reduced to one, two parent projection reads
reduced to one, one target resolution, and zero screenshot calls/PNG bytes on text-only capture.
A synthetic loopback burst of 1,500 messages uses zero per-event HTTP posts and lets later replies
continue while a handler waits. These do not measure model inference or a Mac over Tailscale.

For before/after trials, keep Astra/high settings identical and separate cold attachment from warm
loops. Use a normal form and a busy SPA with delayed hydration, continuous events and an iframe,
then repeat in the Mac's native browser over Tailscale. Record RTT, transferred bytes, median/p95
loop time and task success. Verify synthetic saved logins, human takeover, stale refs, cancellation,
disconnects and partial failures without duplicate actions. A 20% lower median is a proposed target,
not a measured result or promised speedup.
