import { readFile } from "node:fs/promises";
import { changelogSection } from "./changelog-section.ts";
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const changelog = await readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const pending = changelogSection(changelog, version);
if (!pending)
  throw new Error(
    `Add release notes for ${version} under its heading or a matching Unreleased candidate before tagging.`,
  );
console.log(`${pending}\n
On Apple Silicon Macs, open the DMG and drag Tot into Applications. On Linux x64, download the AppImage. To update from Rune 0.80.0, open Tot chat and press **⌘,** on Mac or **Ctrl+,** on Linux. Choose **Updates → This desktop app → Check for updates**, then download the release and choose **Install & relaunch**. Tot 0.79.0 users can start from their existing Electron updater.

During first setup, choose this computer to host Tot or enter a private pairing link to use an existing host. Conversations and projects stay on the selected host. iPhone uses a separate development build. A paired iPhone with update access can request a host update from **Settings → System → Host updates** while the hosting desktop is open and supports coordinated updates.

For a verified manual installation, download the release's install.sh and run it with --version ${version}.

Source: ${process.env.GITHUB_SHA}\n`);
