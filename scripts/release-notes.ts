import { readFile } from "node:fs/promises";
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const changelog = await readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const pending = changelog
  .split("## Unreleased\n")[1]
  ?.split(/\n## /)[0]
  ?.replace(/^Candidate:.*\n/m, "")
  .trim();
if (!pending) throw new Error("Add release notes under Unreleased before tagging.");
console.log(`${pending}\n
Install the Linux x64 AppImage or the Apple Silicon Mac Electron app. On either platform, choose **Host on this computer** or **Connect to existing Tot**. Linux AppImage installs support in-app download and restart updates. Mac builds are unsigned and require manual installation; automatic Mac installation is disabled until signing is configured.

To reuse your existing Tot, open a private one-use pairing link from its host. Release downloads contain clean host program code, not a conversation database, accounts, credentials or preset host address. Existing Linux desktop users select **Host on this computer** once in connection settings to adopt their development service. Existing users keep their state on their selected host; Linux host adoption creates a private backup and verifies the same instance and conversation. Selected hosts and device pairing persist across updates. Browser and phone/PWA clients open their host's private HTTPS address and pair once.

For a verified install, download install.sh and run it with --version ${version}. Private hosting and device setup are documented at this tag. Provider installations and supported login remain explicit on the chosen host. This release does not fix remote browser streaming latency.

Source: ${process.env.GITHUB_SHA}\n`);
