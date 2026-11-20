# Results, recovery and everyday work

Desktop and iPhone connect to the same Tot host. Results and decisions belong to their exact tasks and worker environments. A finished worker run is a result to inspect; it does not approve, merge or release anything.

## iPhone notifications

Open Settings → Notifications in Tot and enable alerts. Allow notifications in iPhone Settings when prompted. Opening an alert loads its task or pending decision through your existing host pairing. Resolved decisions fall back to the current Decisions view; alerts from another host cannot open work in the current host.

Native alerts use Apple Push Notification service, independently of browser Web Push. The app needs a paid Apple Developer team, the explicit `dev.tot.native` App ID with Push Notifications, and a matching provisioning profile. `TOT_APNS_ENVIRONMENT` in the app configuration defaults to `development` for directly installed development-signed builds. Distribution-signed builds must use their matching `production` environment.

On the host, set `TOT_APNS_CREDENTIALS_FILE` to a private JSON file containing `keyId`, `teamId` and `privateKey` (the APNs-enabled `.p8` PEM). Keep it outside the source checkout and installed program files with permissions restricted to the host owner. Configure `TOT_APNS_TOPIC` and `TOT_APNS_ENVIRONMENT` to match the app. Never include these credentials in releases, logs, or chat. Existing host updates retain these environment settings.

Alerts identify the routine or project task when a name is available. Choose alerts for chat replies, project work, routine results, and questions or approvals in Notifications settings. Revoked devices stop receiving them. Temporary Apple rejections retry with a bounded delay; uncertain sends are retained without blind replay. Delivery status is visible in Notifications settings. Notification delivery never replaces the durable conversation or proves the user read a result.

## Returning to Tot

iPhone retains a bounded, device-protected, backup-excluded copy of recent conversation messages and tasks. On reopening, it shows that reading copy with a reconnect notice while loading authenticated host state. Cached permissions and decisions are excluded, and cached state cannot authorize sending. Expired access requires pairing again. Disconnecting removes the local conversation copy; host history remains intact.

Connection settings show the last synchronization and explain recognizable network, certificate, access and host failures. Reconnection is automatic; Retry connection requests another attempt. A network timeout alone cannot establish whether the host is asleep or its service has stopped.

## Everyday workflows

On desktop, open Settings → Apps & connections → Everyday workflows. Save an editable planning, meeting, inbox, document or research prompt, then open Saved prompts in the composer to review and send it.

On iPhone, open Settings → Workflows & connections. Prepare a request in the normal composer or use a shared saved prompt. An existing draft is preserved when adding a request. The installed-app list comes from the host’s selected provider. Installation does not prove sign-in; Tot checks access when you send the request. Missing access remains explicit. These workflows do not send email, edit calendars, purchase, share documents or bypass approvals.
