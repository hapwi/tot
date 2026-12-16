// Runs before the Vitest worker loads tests. Keeps the suite off the
// operator's home, XDG config, and Tot data directory. Also drops file
// descriptors inherited from a running Tot or T3 Code process so a worker
// cannot read or write that host's files.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function isHostTotDescriptor(target) {
  return (
    target.includes("/.config/t3code") ||
    target.includes("/.config/tot") ||
    target.includes(".mount_T3-Code") ||
    target.includes("T3-Code.AppImage") ||
    target.includes("/.local/share/t3code") ||
    target.includes("/.local/share/tot")
  );
}

try {
  for (const entry of fs.readdirSync("/proc/self/fd")) {
    const fd = Number(entry);
    if (!Number.isInteger(fd) || fd <= 2) continue;
    let target = "";
    try {
      target = fs.readlinkSync(`/proc/self/fd/${fd}`);
    } catch {
      continue;
    }
    if (!isHostTotDescriptor(target)) continue;
    try {
      fs.closeSync(fd);
    } catch {
      // The descriptor can disappear while we read the directory.
    }
  }
} catch {
  // /proc is absent outside Linux; HOME isolation below still applies.
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-test-home-"));
const configHome = path.join(root, ".config");
const dataHome = path.join(root, ".local", "share");
const cacheHome = path.join(root, ".cache");
const t3Home = path.join(root, "t3code");
for (const directory of [configHome, dataHome, cacheHome, t3Home]) {
  fs.mkdirSync(directory, { recursive: true });
}

process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.XDG_CONFIG_HOME = configHome;
process.env.XDG_DATA_HOME = dataHome;
process.env.XDG_CACHE_HOME = cacheHome;
process.env.T3CODE_HOME = t3Home;
