# Connect the hosted interface to your Tot machine

Tot's Vercel project serves static React assets. Your running Tot service owns memory, projects, messages, settings, T3 OAuth, and provider access. There is no cloud application backend or tenant database.

For the unreleased built-in host connection and compatibility with existing Serve setups, see [private networking](private-network.md). Connecting devices continue to use Tailscale and Tot pairing.

## Set up the host

On first host setup, paste your regular T3 Code instance’s MCP URL and approve access in T3. This connection is saved on the Tot host and reused by every paired device. A local URL such as `http://127.0.0.1:3773/mcp` works when T3 runs on the Tot host; an HTTPS address explicitly approved on the host can point to another reachable T3 instance.

On the host computer, open **Settings → Host & devices** and enable **Tailscale access**. Tot uses Tailscale Serve for private HTTPS while its service stays on loopback. Port 8443 is the default so it does not replace T3’s listener; an occupied port is refused. Both devices must already be signed in to the same authorized Tailscale network. Tot never enables Funnel.

Existing installations using `TOT_PUBLIC_ORIGIN` retain that configured address and manage their listener outside Tot. They can still create pairing links in Settings. No public backend, domain purchase or T3 Connect relay is required.

## Pair a device

1. On the host, choose **Settings → Connect my phone**. You can also open **Settings → Host & devices → Pair device**.
2. Name the device, choose its access, and create a pairing link.
3. Open the link in a browser on the other device, or paste it into the Tot desktop connection window. Confirm the device name and connect.

Links work once and expire after five minutes. Credentials stay in the URL fragment, which is removed by the client before chat opens and is never sent in an HTTP request. Cancel an unused link on the host, or revoke a paired device from its device list. Do not share links in chat or logs.

For a separately hosted frontend, expand **Separate web client** and enter its exact HTTPS origin before creating the link. The link opens that frontend and grants access only from that approved origin. There is no invitation file to transfer.

The existing `scripts/pair-machine.ts` CLI remains available for legacy integrations and terminal administration. Its private JSON invitations are not the desktop/web setup flow.

`--access read` grants read-only data and streams. `--access control` also grants chat, preferences, model selection, agent controls, pending answers, T3 connection renewal, and work management. These permissions remain limited by the host's T3 grant and existing approval rules. The default is read only.

Approved browser access expires after 30 days. **Machines** lists saved devices and supports reconnect, add, revoke, and forget. The host must remain online. Each request captures one endpoint and instance ID. Machine switches abort old requests and remount the chat with separate draft, reply, and outbox storage. Existing local-interface storage keys retain their names.

**Revoke device** invalidates the host grant and closes that device's event streams. **Forget here** removes only the browser record. Host revocation is also available without the browser.

```sh
node scripts/pair-machine.ts list
node scripts/pair-machine.ts revoke --device '<device-id>'
```

## Keep T3 approval on the host

The existing local Tot service reuses its own authorized T3 MCP connection. The hosted browser never receives the T3 credential. New or renewed T3 authorization uses a callback at the configured Tot backend origin. Complete approval in the separate T3 browser page, then refresh the connection in Tot. Project-worker providers stay in regular T3. Configure and authenticate Tot Chat providers once on the Tot Linux host as described in [host provisioning](managed-runtime.md). Client devices need no provider installation or login.

Host-approved HTTPS T3 addresses are recorded in the authorized T3 connection; `TOT_T3_PUBLIC_ENDPOINT` remains supported for preconfigured hosts. Do not add the hosted website to `TOT_ALLOWED_ORIGINS`. Hosted-origin authority comes from a local invitation and device grant, not the legacy local-interface allowlist. The listener stays on loopback behind the existing private HTTPS proxy.

## Build and deploy only the interface

Keep the normal local build separate from hosted output so deployment preparation cannot replace the running interface's files.

```sh
npm run build
VITE_TOT_HOSTED=1 TOT_BUILD_DIR=/tmp/tot-hosted-build npm run build
```

`TOT_BUILD_DIR` must name a directory reserved for generated files. Vite empties it. The hosted build opens on machine pairing and allows only HTTPS backend endpoints. Deploy only that static output using Vercel's Build Output API or the root `vercel.json`. Do not upload `.env.local`, Tot data, SQLite databases, source-control metadata, or host credentials. No Git push or version change is required.

The hosted CSP permits HTTPS connections and authenticated blob media. The client sends bearer and instance headers with credentials omitted and redirects rejected. Streaming uses authenticated fetch rather than EventSource. Media, project icons, file links, and sandboxed artifacts use authenticated fetches and browser object URLs, never token query parameters. Artifact documents retain an opaque script sandbox and an explicit restrictive content policy.

The frontend origin is trusted with the device token and data it displays. Tokens persist in that browser origin's localStorage. This is bearer access, not hardware-bound device identity. A compromised frontend or stolen token can abuse the approved grant until expiry or revocation. The host stores only token hashes. Exact Host, Origin, instance, endpoint, scope, and expiry checks apply before hosted API handlers. Existing T3 execution ceilings remain in force.

## Focused verification

```sh
node --test test/pairing.test.ts
node --no-warnings scripts/verify-pairing-live.ts https://tot-host.example https://tot-client.example
```

The first check starts two isolated real Tot processes and tests authorization, separate state, media, writes, and stream revocation. The second creates a disposable local read-only pairing facade and uses the existing private HTTPS Tot API for state, a fresh T3 read, and SSE. It never extracts a T3 token or sends work. It removes its separate data directory when finished.

The facade check proves the new guard against actual supported live data and streaming. It does not prove direct hosted-browser pairing until the root owner applies the released source and activates the service. That final check must use the deployed HTTPS frontend against the private HTTPS backend. No browser CORS bypass or insecure TLS mode is a valid substitute.

## Integration ownership

This outcome is `c3aa37c7-ba1f-4d96-8d32-6a68bb67c382`. Its baseline is released main `f9263bb49de89bd116cf1cbe68fc49bf05435acf`. The earlier isolated prototype `ee2eef10aeda13197ea5d3486e7129e1914398d7` remains historical and is not the production adapter.

The root owner retains the separate uncommitted status fix in `src/engine.ts`, `src/work-execution.ts`, `web/src/components/work-status.tsx`, and `test/running-recovery.test.ts`. Pairing does not modify those paths. The released patch contains only explicit pairing, API, resource, scoped client-storage, build, test, and documentation paths. Apply it without resetting or replacing those status changes. Root integration, final combined builds, and actual service activation remain with that owner.
