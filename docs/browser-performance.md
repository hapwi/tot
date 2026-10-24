# Browser performance

Tot keeps the page and login profile on the requesting desktop. Its bundled backend executes the
supported browser operations; regular T3 is not part of this browser path.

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

Text-only snapshots skip PNG capture/transfer while retaining masking and references. Image/save
requests retain real captures. Other capture consumers keep their defaults. Invisible desktop
cursor pacing and optional post-action favicon lookups no longer delay actions. This is a focused
patch to the pinned backend, not an upstream upgrade.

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
