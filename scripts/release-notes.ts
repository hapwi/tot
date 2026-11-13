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
Install the Linux x64 AppImage or the Apple Silicon Mac Electron app. On either platform, choose **Host on this computer** or **Connect to existing Tot**. Both apps update from inside Tot: the top-right update button downloads the exact release, then installs and restarts on a second click. The Mac app is signed with a Developer ID, notarized and stapled, and signed builds update through Electron's updater. Macs still on 0.17.0 or 0.17.1 need a one-time manual installation because those builds lack their updater configuration.

To reuse your existing Tot, open a private one-use pairing link from its host. Release downloads contain clean host program code, not a conversation database, accounts, credentials or preset host address. Existing Linux desktop users select **Host on this computer** once in connection settings to adopt their development service. Existing users keep their state on their selected host; Linux host adoption creates a private backup and verifies the same instance and conversation. Selected hosts and device pairing persist across updates. Browser and phone/PWA clients open their host's private HTTPS address and pair once.

For the first stable release, existing alpha updaters do not recognize stable version numbers. Run the exact stable installer once (or use a separately authorized compatibility update); after that, updates use the in-app updater. Publication does not install or restart an app.

For a verified install, download install.sh and run it with --version ${version}. Private hosting and device setup are documented at this tag. Provider installations and supported login remain explicit on the chosen host. This release does not fix remote browser streaming latency.

Source: ${process.env.GITHUB_SHA}\n`);
