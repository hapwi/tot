# Opt-in web push

Tot 0.4.0-alpha.3 adds opt-in notifications for accepted project workers. Push is off until the host is configured and each browser explicitly opts in through Settings > Preferences > Notifications on this device.

## Host configuration

Use Tot's existing private HTTPS origin. Keep its listener, exact-origin checks, pairing scopes and pending-input approvals. No new hosted service, Firebase project, APNs certificate or Apple developer account is needed. Browser vendors run the push services. The Tot host needs outbound HTTPS to those services and must stay running to observe workers and submit notifications.

Generate a new VAPID pair for Tot. Keep the private key in the host's ignored environment file or secret manager. Never reuse Pickem credentials. The `web-push` dependency supplies key generation through `generateVAPIDKeys()`. Configure these variables privately, then restart the companion service at a safe conversation boundary.

- `TOT_PUSH_ENABLED=1` explicitly enables host delivery.
- `TOT_PUSH_PUBLIC_KEY` is the URL-safe base64 public key.
- `TOT_PUSH_PRIVATE_KEY` is the matching private key.
- `TOT_PUSH_SUBJECT` is a real operator contact, such as a `mailto:` address or HTTPS contact page. Safari rejects an HTTPS localhost subject.

Missing or invalid configuration leaves subscription creation and delivery disabled. The public key is returned by the authenticated status API. Private keys, subscription keys and endpoint capabilities stay in private host state. Key rotation requires disabling the old browser subscription and enabling it again.

## Device requirements

- Use HTTPS for remote devices. Loopback HTTP is suitable for local browser development. Plain private-network HTTP is not a secure context.
- On iOS and iPadOS 16.4 or later, add Tot to the Home Screen, open that installed web app, then tap Enable notifications. Safari tabs on those platforms cannot opt in. Browser and OS notification permission must allow delivery.
- Android Chrome and supported desktop browsers use the Push API and a service worker. Installation is not generally required for those browser implementations. macOS Safari supports standards-based Web Push from Safari 16 on macOS 13 or later. Capability detection decides whether Tot offers enablement.
- Permission is requested only inside the explicit Enable button gesture. Dismissal or denial does not enable delivery. Use browser settings to reverse denial. Disable removes host delivery first, then unsubscribes the browser.
- Native Electron and Mac WebView packaging is outside this slice. Use a supported browser or installed web app. OS Focus settings, browser policies, connectivity and power management can delay or suppress notification display. Desktop Chrome may need to keep running in the background. Android can wake the browser to receive push, as described in [Google's push FAQ](https://web.dev/articles/push-notifications-faq).

The service worker has no fetch handler, asset cache or offline chat copy. It cannot pin an old shell build. Notification clicks focus an existing Tot window without reloading its draft, or open the app. The shell checks the Tot instance and T3 environment, then resolves the exact worker through the existing authorized read-only work-area API. A click never answers a question or grants permission.

The Apple touch icon uses the opaque 180px Tot marble logo (`tot-v4-180.png`; the filename changes when the logo does so installed icons refresh). Standard root and embedded-client touch-icon URLs resolve to the same artwork. Both light and dark PWA manifests retain Tot's 192px and 512px icons and the 512px maskable icon. The embedded client's legacy manifest URL points to that shared manifest. [Apple documents the explicit touch-icon link and root fallback](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html). An installed iPhone app can keep an older cached icon even after a refresh. If necessary, add Tot's HTTPS root address to the Home Screen again. Removing and reinstalling the web app can reset its device permission and push subscription, which then require opt-in again. Server conversation history is retained, but save any local draft first.

## Events and delivery evidence

The host observes only Tot's accepted project worker references in the current authorized T3 project inventory. It checks the exact thread, project and run using the supported `t3_thread_read` interface. It does not scrape T3 storage, infer completion from an assistant message, or notify on routine progress. Polling continues without an open browser or an idle coordinator and is bounded to 16 reads per pass, at least 15 seconds between reads for a run. Existing verified pending-input records supply requests for input. Pending or unverified run states never imply success. A completed run with an open question waits for that question to clear.

Each completed or failed run has one terminal event. Each verified pending question has one input event, independent of question schema changes. Notifications use fixed private text without project names, chat excerpts, answers or secrets. They mean the worker finished or failed, not that its implementation passed review or shipped. Initial subscription establishes a baseline to avoid replaying historical results. New devices do not receive earlier events.

Subscriptions belong to a browser's HttpOnly device cookie or a scoped paired-device grant and client origin. Pairing read access can inspect only that device's status. Changes require settings write access. Revoked or expired paired devices and expired subscriptions are removed from delivery. Only the standard Google, Mozilla and Apple push hosts are accepted, preventing user-controlled endpoints from turning the host into a network proxy. Additional browser push providers need an explicit vetted host addition.

Each event and subscription pair has a durable unique delivery claim. A crash after claiming becomes uncertain and is not resent automatically. HTTP 404 and 410 remove expired endpoints. Other rejected requests remain failed, and transport errors remain uncertain. There is no automatic retry that could duplicate an uncertain delivery. A push-service acceptance is recorded as accepted, never as proof the device displayed it. Disabling cannot recall a message the push service already accepted. The push TTL is one hour.

## Reference and verification

Relevant read-only references were Pickem's `src/lib/push-client.ts` and `public/sw.js`, plus Pickem Host's `public/push-worker.ts` and `convex/pushDispatch.ts`. Tot reuses the standard registration, VAPID, visible push and expired-subscription patterns. It does not copy their credentials, Convex schema, offline caching, campaign automation or private copy.

Primary platform sources are [WebKit's iOS and iPadOS Web Push announcement](https://webkit.org/blog/13878/), [WebKit's Safari Web Push requirements](https://webkit.org/blog/12945/meet-web-push/), [Apple's Web Push documentation](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers), [Google's Web Push overview](https://web.dev/articles/push-notifications-overview), and the [web-push library documentation](https://github.com/web-push-libs/web-push).

Focused verification uses `node --test test/push.test.ts` with isolated state and a fake push transport. It covers auth and origin boundaries, device ownership, duplicate events, terminal and pending-input evidence, revoked devices and expired endpoints. `TOT_BUILD_DIR=out/push-preview npm run build` builds the shell without replacing the active alpha.2 assets. These checks cannot prove actual device delivery. No device has been subscribed or sent a test push by this implementation task.
