# Connect the hosted interface to your Tot machine

Tot's Vercel project serves static React assets. Your running Tot service owns memory, projects, messages, settings, T3 OAuth, and provider access. There is no cloud application backend or tenant database.

Choose the static frontend's HTTPS origin and configure the Tot host's private HTTPS origin with `TOT_PUBLIC_ORIGIN`. The browser's machine must have access to that private network. No Funnel, public backend listener, domain purchase, or T3 relay credential is part of this setup.

## Approve a browser

Replace the example HTTPS origins with your configured host and frontend origins. Run this on the Tot host after activating the pairing-enabled service. Set `TOT_DATA_DIR` if the service uses a non-default directory. The local control socket belongs to that running Tot instance.

```sh
node scripts/pair-machine.mjs grant --origin https://tot-client.example --label "My browser" --access control --out /tmp/tot-browser-invitation.json
```

The output file is private, expires after five minutes, and works once. Select it under **Add a machine with its private invitation** on the website. Never paste the file contents into chat or logs. Delete the file after pairing. The code does not appear in a URL or console output.

`--access read` grants read-only data and streams. `--access control` also grants chat, preferences, model selection, agent controls, pending answers, T3 connection renewal, and work management. These permissions remain limited by the host's T3 grant and existing approval rules. The default is read only.

Approved browser access expires after 30 days. **Machines** lists saved devices and supports reconnect, add, revoke, and forget. The host must remain online. Each request captures one endpoint and instance ID. Machine switches abort old requests and remount the chat with separate draft, reply, and outbox storage. Existing local-interface storage keys retain their names.

**Revoke device** invalidates the host grant and closes that device's event streams. **Forget here** removes only the browser record. Host revocation is also available without the browser.

```sh
node scripts/pair-machine.mjs list
node scripts/pair-machine.mjs revoke --device '<device-id>'
```

## Keep T3 approval on the host

The existing local Tot service reuses its own authorized T3 MCP connection. The hosted browser never receives the T3 credential. New or renewed T3 authorization uses a callback at the configured Tot backend origin. Complete approval in the separate T3 browser page, then refresh the connection in Tot. Project-worker providers stay in regular T3. Configure and authenticate Tot Chat providers once on the Tot Linux host as described in [host provisioning](managed-runtime.md). Client devices need no provider installation or login.

The current implementation uses the existing exact `TOT_PUBLIC_ORIGIN` and `TOT_T3_PUBLIC_ENDPOINT` settings. Do not add the hosted website to `TOT_ALLOWED_ORIGINS`. Hosted-origin authority comes from a local invitation and device grant, not the legacy local-interface allowlist. The listener stays on loopback behind the existing private HTTPS proxy.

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
node --test test/pairing.test.js
node --no-warnings scripts/verify-pairing-live.mjs https://tot-host.example https://tot-client.example
```

The first check starts two isolated real Tot processes and tests authorization, separate state, media, writes, and stream revocation. The second creates a disposable local read-only pairing facade and uses the existing private HTTPS Tot API for state, a fresh T3 read, and SSE. It never extracts a T3 token or sends work. It removes its separate data directory when finished.

The facade check proves the new guard against actual supported live data and streaming. It does not prove direct hosted-browser pairing until the root owner applies the released source and activates the service. That final check must use the deployed HTTPS frontend against the private HTTPS backend. No browser CORS bypass or insecure TLS mode is a valid substitute.

## Integration ownership

This outcome is `c3aa37c7-ba1f-4d96-8d32-6a68bb67c382`. Its baseline is released main `f9263bb49de89bd116cf1cbe68fc49bf05435acf`. The earlier isolated prototype `ee2eef10aeda13197ea5d3486e7129e1914398d7` remains historical and is not the production adapter.

The root owner retains the separate uncommitted status fix in `src/engine.js`, `src/work-execution.ts`, `web/src/components/work-status.tsx`, and `test/running-recovery.test.js`. Pairing does not modify those paths. The released patch contains only explicit pairing, API, resource, scoped client-storage, build, test, and documentation paths. Apply it without resetting or replacing those status changes. Root integration, final combined builds, and actual service activation remain with that owner.
