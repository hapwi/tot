import test from "node:test";
import assert from "node:assert/strict";
import { launchAgent, serviceFile, serviceLabel, serviceName, totInstance } from "../src/host-service.ts";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceIdentity } from "../src/source-identity.ts";

test("Mac host and native backend services have separate labels and escape argument/environment values", () => {
  const text = launchAgent({
    unit: "tot-local.service",
    args: ["/Applications/Tot & Co/bin/node", "<entry>"],
    cwd: "/state & work",
    environment: { HOME: "/Users/owner", PATH: "/opt/bin:&data" },
    log: "/private/host.log",
  });
  assert.match(text, /com\.hapwi\.tot-host/);
  assert.match(text, /Tot &amp; Co/);
  assert.match(text, /&lt;entry&gt;/);
  assert.equal(text.includes("<entry>"), false);
  assert.equal(
    serviceFile("tot-chat.service", "darwin", "/Users/owner"),
    "/Users/owner/Library/LaunchAgents/com.hapwi.tot-chat.plist",
  );
});
test("a development instance gets its own service names and leaves the installed ones unchanged", () => {
  assert.equal(serviceName("tot-chat.service", ""), "tot-chat.service");
  assert.equal(serviceName("tot-chat.service", "dev"), "tot-dev-chat.service");
  assert.equal(serviceName("tot-coordinator-t3.service", "dev"), "tot-dev-coordinator-t3.service");
  assert.equal(serviceLabel("tot-local.service", ""), "com.hapwi.tot-host");
  assert.equal(serviceLabel("tot-local.service", "dev"), "com.hapwi.tot-host.dev");
  assert.throws(() => totInstance("../dev"), /TOT_INSTANCE/);
});
test("installed release source identity detects modified program files without reading private state", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-host-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/server.ts"), "export const release = true;\n");
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "0.4.0-alpha.10" }));
  const sourceDigest = sourceIdentity(root).sourceDigest;
  await writeFile(
    join(root, "tot-host-release.json"),
    JSON.stringify({
      product: "Tot",
      version: "0.4.0-alpha.10",
      sourceCommit: "a".repeat(40),
      sourceDigest,
    }),
  );
  assert.equal(sourceIdentity(root).sourceDirty, false);
  await writeFile(join(root, ".env.local"), "PRIVATE_CONFIGURATION=not-part-of-source\n");
  assert.equal(sourceIdentity(root).sourceDirty, false);
  await writeFile(join(root, "src/server.ts"), "export const release = false;\n");
  assert.equal(sourceIdentity(root).sourceDirty, true);
  assert.equal(
    (await readFile(join(root, ".env.local"), "utf8")).includes("PRIVATE_CONFIGURATION"),
    true,
  );
});
