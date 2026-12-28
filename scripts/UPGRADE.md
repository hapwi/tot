# Moving an installed Tot host to Blood

Use the computer that hosts your conversations. A paired desktop can upgrade
its own app independently. It cannot move the host's data.

## Update from a desktop-managed host

Choose **Update** on the hosting desktop. A compatible update waits for active
work and decisions, stops the old services and copies the stores into a private
folder. Tot checks the new host’s identity and version before switching the
installation record and reopening the desktop. The original stores stay in
place. If copying or verification fails, Tot asks the previous supervisor to
restart the original host. Check the chat and provider connections after
relaunch. Some providers may need a new session.

Subsequent Blood updates take a temporary SQLite snapshot. Tot removes
that snapshot after it verifies the new host and saves the installation
record to disk. This cleanup leaves the original migration stores intact.

## Manual upgrade for older installations

Use these steps for a separately managed service, an older desktop without
the safe quit check or a package without the update launcher.

1. Finish work, quit the previous desktop and stop its host and chat service.
   Keep a private backup of the app, its host folder, data and workspace.
   Allow room for a second copy of the databases and attachments.
2. Install the Blood desktop package manually. Keep the old app for
   recovery. On Mac, the installer’s `--replace` option saves it alongside
   the new app.
3. Open the new desktop and choose **Upgrade this computer**. Tot checks the
   installation record, release, service, port and database ownership. The
   upgrade reads the stopped installation, copies its data to a private folder
   and starts Blood. Tot switches the installation record only once the new
   host answers with the expected instance, conversation, version and commit.
4. Check the original chat, projects, attachments, provider and private
   connection settings before restarting work. An interrupted run can appear
   stopped. Inspect its working tree before requesting a retry. A provider
   may need a new session inside the same conversation. Scheduled work can
   resume when the host starts.

The host folder is `~/Library/Application Support/tot-host` on Mac and
`${XDG_DATA_HOME:-$HOME/.local/share}/tot-host` on Linux. The original
`installation.json` identifies the old data folder. Keep both folders.
The upgrade saves the previous receipt and service under `native/previous`,
keeps the original databases and combines their data in `native/state/tot.db`.
The Blood host uses this one file for chat, settings and project execution.
Attachments and project workspaces stay in their own folders.

The old service's explicit values take precedence over `host.env`. Tot reads
the private origin, external project endpoint, APNs settings, webhook wake
path and Codex home as plain settings. Keep file paths absolute. Other custom
variables stay in the original file. Tot never runs that file. Workspace
files, repositories, CLI sign-ins and provider sessions can still be shared.

### Older system services

If the previous installation ran under systemd or launchd, disable and unload
its host and chat services first. Preserve both definitions outside the
service manager's search path. Put the original unedited host definition at
`offline/host-service` inside the host folder. Use the exact file recorded by
the installer. Desktop-managed installations skip this step.

If Tot refuses the import, keep the original installation. A retry preserves
a matching interrupted copy in `unconfirmed-*`. For a missing receipt,
a customized service or a separately managed installation, use the isolated
trial below. Never delete a database or installation record to force setup.

## Later Blood updates

Use Settings → Updates. The desktop verifies the package. Blood prepares a
private release folder before the running host gives up its port. Busy hosts
defer replacement. Tot saves a consistent snapshot of `tot.db` under
`native/update-*/previous` and checks the replacement before switching the
receipt. On failure Tot tries to reopen the previously selected Blood host.
Keep the backup until you have verified your work.

If you already use a Blood host with `tot-dev.sqlite` and
`tot-dev.execution.sqlite`, the first update backs up both files. Allow room
for the backup and the combined database. Tot checks the installation IDs,
copies the committed data to a private staging folder and verifies the new
file before selecting it. The previous host can still open its original
files if the update fails. After a successful switch, use only `tot.db`.
The usage chart can rebuild its cache from local session logs.

## Recovery

Quit Tot and confirm its host is offline before restoring anything. Preserve
the entire current installation separately. Restore the pre-upgrade app,
host folder, service definitions and data together from your private backup.
Reopen the previous application and verify its instance and conversation.
Changes made only in the new database remain in the saved copy. Restoring
a backup cannot undo changes to shared files or remote provider sessions.
Keep each database with its own journal files. When restoring an earlier
two-file installation, restore the matching pair from the same backup.

## Isolated trial for a manually managed host

This copies an owned installation without changing the selected desktop host.
Keep the two hosts offline from one another.

1. Finish or stop pending work. Quit Tot and its host, including the old chat
   server. Back up the old data and workspace. The workspace stays linked so
   provider conversations can resume. Changes to workspace files, remote
   repositories and provider sessions are shared and cannot be rolled back
   by switching databases.
2. From the directory containing this bundle's `bin/tot-host`, set `old` to
   the absolute directory containing `tot.sqlite` and `chat/backend-data`.
   Choose a new, separate, private directory outside the original tree.
   Only run this command when you want to copy the data.

   ```sh
   old=/absolute/path/to/old-data
   new=/absolute/path/to/new-data
   host="$PWD/bin/tot-host"
   (umask 077 && mkdir "$new" && cd "$new" &&
     env -i HOME="$HOME" PATH="$PATH" TOT_UPGRADE_FROM="$old" "$host")
   ```

3. Require a successful exit. Compare the reported instance and environment
   with the old host. Review stopped runs and skipped photos. On failure,
   preserve both folders. Never delete an upgrade marker or open a partially
   copied database. Use a new destination for another attempt.
4. To try the copy, stay in the bundle directory. Supply the exact IDs from
   the report and an absolute path to Codex. Use a free loopback port. Starting
   the copy can resume scheduled work. Keep the old host stopped.

   ```sh
   env -i HOME="$HOME" PATH="$PATH" TOT_HOST_RELEASE=1 TOT_PORT=4317 \
     TOT_BLOOD_CODEX=/absolute/path/to/codex TOT_DATA_DIR="$new" \
     TOT_NATIVE_INSTANCE='reported-instance' TOT_NATIVE_ENVIRONMENT='reported-environment' \
     "$host"
   ```

### End the trial

Finish pending work and stop the trial process. Confirm it has exited. Preserve
the new directory separately. Reopen the previous application with its original
host and verify the original instance and environment before sending a message.
Work recorded only in Blood stays in the new directory. Do not point the old
server at the Blood database or copy individual files between installations.
