import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { snapshotChatBridge, snapshotChatLauncher } from "../src/chat/bridge-snapshot.ts";

test("editing a development wrapper creates a separate snapshot and leaves the installed launcher and dependencies unchanged", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-bridge-isolation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "checkout/src"),
    owned = join(directory, "private");
  for (const file of [
    "chat/browser-runtime.ts",
    "service-lease.ts",
    "shared/browser-transport.ts",
    "shared/browser-duplex.ts",
  ]) {
    await mkdir(dirname(join(source, file)), { recursive: true });
    await writeFile(join(source, file), `// original ${file}\n`);
  }
  const first = await snapshotChatBridge(source, owned);
  const content = `exec node '${first}' backend\n`;
  const launcher = await snapshotChatLauncher(owned, content);
  assert.equal(await snapshotChatBridge(source, owned), first);
  assert.equal(await snapshotChatLauncher(owned, content), launcher);
  await writeFile(join(source, "chat/browser-runtime.ts"), "// changed source\n");
  const next = await snapshotChatBridge(source, owned);
  assert.notEqual(next, first);
  assert.equal(await readFile(first, "utf8"), "// original chat/browser-runtime.ts\n");
  assert.equal(
    await readFile(join(dirname(first), "../shared/browser-duplex.ts"), "utf8"),
    "// original shared/browser-duplex.ts\n",
  );
  const nextLauncher = await snapshotChatLauncher(owned, `exec node '${next}' backend\n`);
  assert.notEqual(nextLauncher, launcher);
  assert.equal(await readFile(launcher, "utf8"), content);
  await writeFile(next, "// tampered\n");
  await assert.rejects(snapshotChatBridge(source, owned), /bridge changed/);
  assert.equal(
    await readFile(next, "utf8"),
    "// tampered\n",
    "verification never overwrites installed code",
  );
});
