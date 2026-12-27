# Routine webhook relay

The routine webhook relay is optional. Use it when the sending system cannot reach the Tot host directly or the host is sometimes offline. Run the relay on another machine that stays reachable, such as a small server or an always-on computer on your tailnet. It accepts authenticated webhook posts, writes each event to its own SQLite database before it acknowledges the post, and forwards the event to one Tot webhook routine.

The relay is a standalone Blood executable. Run `scripts/tot relay` in a checkout with Blood 0.0.22 or use `scripts/tot build-relay` and run `backend/blood/.blood/tot-relay` with the same arguments. It uses a separate database and makes no account or network configuration changes. To keep an existing queue, stop the previous relay first and reuse its configuration and database. Paths in the configuration are relative to its directory.

## Set up

1. In Tot, create a `webhook` event routine. Then open Tasks → Scheduled → Webhook connection and create its key. Copy the endpoint and the key.
2. On the relay machine, create two more keys:

   ```sh
   scripts/tot relay keygen   # inboundKey, for the sending system
   scripts/tot relay keygen   # wakeKey, for the Tot host
   ```

3. Write the configuration file, for example `~/.config/tot-relay/relay.json`, and make it private with `chmod 600`. The relay refuses to start if group or other users can read the file.

   ```json
   {
     "listen": { "host": "127.0.0.1", "port": 8787 },
     "database": "relay.sqlite",
     "inboundKey": "<key for the sending system>",
     "wakeKey": "<key for the Tot host>",
     "upstream": {
       "url": "https://tot-host.example.ts.net/hooks/routines/<routine-id>",
       "key": "<the routine's webhook key from Tot>"
     }
   }
   ```

4. Start the relay:

   ```sh
   scripts/tot relay serve --config ~/.config/tot-relay/relay.json
   ```

   You can set `TOT_ROUTINE_RELAY_CONFIG` instead of `--config`. The relay writes one JSON line for each event to standard output. It never logs keys or payloads.

5. Point the sending system at the relay. Send the same body that Tot's endpoint accepts:

   ```http
   POST /hook
   Authorization: Bearer <inboundKey>
   Content-Type: application/json

   { "id": "stable-delivery-id", "repository": "owner/repo", "data": { "message": "Build failed" } }
   ```

Configuration fixes the upstream destination and key. Senders cannot choose them. The upstream URL must be exactly one Tot routine path, `/hooks/routines/<id>`, with no query, fragment or embedded credentials. It must use `https`. Plain `http` is allowed only for loopback, or when you set `upstream.allowPlainHttp` on a network that is already encrypted, such as a tailnet. The relay does not follow redirects. Use `SSL_CERT_FILE` for a private CA bundle.

## Expose the relay

The listener accepts `localhost` or an IPv4 address and defaults to `127.0.0.1`. To accept posts from other machines, choose one of these options:

- For a deployed relay, keep the loopback listener and put a TLS reverse proxy in front of it, such as `tailscale serve`, Caddy or nginx.
- Set `listen.tls` to `{ "cert": "<path>", "key": "<path>" }` and set `listen.host` for direct TLS testing. Use a leaf-first PEM chain and an unencrypted private key. The pinned Blood TLS library is experimental.
- On an encrypted private network only, set `listen.host` and `listen.allowPlainHttp: true`.

The relay refuses a non-loopback listener without one of the last two options.

## Wake the relay from the Tot host

The relay retries by itself. A wake only makes recovery faster when the host comes back. To configure wakes on the Tot host, set `TOT_WEBHOOK_RELAY_WAKE_FILE` to the absolute path of a private (mode `0600`) JSON file listing up to 32 HTTPS or loopback relay URLs.

```json
[{ "url": "https://relay.example/wake", "token": "<the relay's wakeKey>" }]
```

The host posts to each URL with `Authorization: Bearer <token>` when it starts and when its embedded tailnet becomes ready. The relay's wake contract is:

- `POST /wake` with no body. The relay answers `202` with `{ "pending": <count>, "blocked": false }`. If an explicit Retry-After from Tot is still in force, the answer also includes `"retryAt": "<ISO time>"`.
- A wrong key gets `401`. Without `wakeKey` in the relay configuration, `/wake` returns `404`.
- A wake clears a key or destination hold, the retry backoff and a paused-routine wait, and makes pending items due now. A wake never removes an unexpired Retry-After from Tot. A wake never starts a second request beside the one in flight, and never changes that request's result.

## Delivery

The relay acknowledges a post only after the event is committed (SQLite WAL with `synchronous=FULL`):

| Relay answer | Meaning |
| --- | --- |
| `202 {accepted:true, duplicate:false}` | The relay stored a new event id. |
| `202 {accepted:true, duplicate:true}` | The relay already has this id with the same body. It does not forward the event again. |
| `409` | The relay already has this id with a different body. |
| `401`, `415`, `413`, `400` | Wrong key, wrong content type, body over the limit, or missing stable `id`. The relay stores nothing. |
| `503` with `Retry-After: 60` | The backlog is full. The relay stores nothing, so the sender should retry later. |

The relay sends one request at a time, oldest due item first. Receiving posts never waits on delivery, so a waiting retry does not delay new acknowledgements. When nothing is due, the relay does no work: it does not poll and has no timers running. Items that are still pending after a restart are sent at startup. Delivery is at-least-once. If a request times out after it reached Tot, the relay sends it again with the same id, and Tot deduplicates by that id.

Tot's answer decides what the relay does next:

| Tot answer | Relay action |
| --- | --- |
| `2xx` | Deletes the body and keeps only an id receipt. |
| `429`, or `503` with `Retry-After` | Waits for every item until the Retry-After deadline (seconds or an HTTP date, kept up to 48 hours). The deadline survives restarts and wakes. Without Retry-After, the relay backs off. |
| Network failure, timeout, `408`, `425`, `502`, `503`, `504` | Backs off for every item: exponential from `minDelayMs` up to `maxDelayMs`, with jitter. |
| `409` (routine paused) | Keeps the items and checks again after `maxDelayMs`, or sooner on a wake. |
| `3xx`, `401`, `403`, `404`, `405`, `410` | Holds every item and stops sending. Fix the configuration, then restart the relay or send a wake. |
| `500` or another `5xx` | Backs off this item only, so the others continue. After `maxAttempts`, the item becomes a dead letter. |
| Other `4xx` | Makes the item a dead letter right away, because sending the same bytes again cannot succeed. |

Long waits sleep in timer chunks of at most one hour. The stored deadline, not the timer, decides when the relay sends. An item that is not accepted before `maxAgeMs` becomes a dead letter. The relay keeps dead letters with their bodies until you requeue or drop them, so it never discards an accepted event silently.

## Limits

Set these under `limits`. The defaults are listed.

| Limit | Default | Purpose |
| --- | --- | --- |
| `maxBodyBytes` | 32000 | Largest accepted post. This is also Tot's limit. |
| `maxBacklog` | 1000 | Pending and dead items stored together. |
| `maxBacklogBytes` | 16 MiB | Body bytes stored together. |
| `maxAgeMs` | 7 days | How long an item may wait before it becomes a dead letter. |
| `maxReceipts` | 10000 | Id receipts kept for delivered events. |
| `retentionMs` | 7 days | Maximum age of a receipt. |
| `maxAttempts` | 20 | Item-level `5xx` attempts before an item becomes a dead letter. |
| `minDelayMs`, `maxDelayMs` | 2 s, 15 min | Backoff range. |

`upstream.timeoutMs` defaults to 10 seconds. The listener accepts up to 100 connections, with a five-second read progress timeout and ten-second idle and write timeouts.

Delivered events keep only an id, a digest and a time. A receipt is deleted when it is older than `retentionMs` or when more than `maxReceipts` exist. After that, a repeated id reaches Tot again, and Tot's own stable-id deduplication covers it. Each accepted post uses indexed lookups and one sum over the bounded unsettled queue, so the cost does not grow with delivered history.

## Operate the relay

```sh
scripts/tot relay status  --config relay.json         # counts, hold, wait and dead letters (no bodies)
scripts/tot relay requeue --config relay.json --all   # or list ids
scripts/tot relay drop    --config relay.json <id>    # delete dead letters
```

The running relay does not watch the database. After `requeue`, send a wake or restart the relay. Run only one relay process for each database.

## Limitations

- One relay forwards to one routine. Run another relay, with its own configuration and database, for each additional routine.
- The relay runs in the foreground. Use systemd, launchd or another supervisor to keep it running.
- The relay stores payload bodies unencrypted in its database until delivery. Keep the database on a disk you trust. Use a private directory (mode `0700`) and restrict the database and config to the owner (mode `0600`).
