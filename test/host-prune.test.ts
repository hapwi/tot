import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneHostLeftovers } from "../scripts/host-install.ts";

test("a finished install keeps only its release and the engine it runs, and no backups", async () => {
  const root = await mkdtemp(join(tmpdir(), "tot-prune-"));
  const base = join(root, "tot-host");
  const owned = join(root, "tot/chat");
  for (const path of [
    "tot-host/releases/0.16.2-aaa/bin",
    "tot-host/releases/0.16.3-bbb/bin",
    "tot-host/releases/0.16.3-bbb.next-12/bin",
    "tot-host/backups/0.16.2-1",
    "tot-host/backups/0.16.3-2",
    "tot/chat/runtimes/old/dist",
    "tot/chat/runtimes/current/dist",
    "tot/chat/backend-data",
  ])
    await mkdir(join(root, path), { recursive: true });
  for (const name of ["tot-chat-launcher-old", "tot-chat-launcher-current", "gateway.key"])
    await writeFile(join(owned, name), "x");

  await pruneHostLeftovers({
    base,
    destination: join(base, "releases/0.16.3-bbb"),
    runtime: {
      distribution: join(owned, "runtimes/current"),
      executable: join(owned, "tot-chat-launcher-current"),
    },
  });

  assert.deepEqual(await readdir(join(base, "releases")), ["0.16.3-bbb"]);
  await assert.rejects(readdir(join(base, "backups")));
  assert.deepEqual(await readdir(join(owned, "runtimes")), ["current"]);
  assert.deepEqual((await readdir(owned)).toSorted(), [
    "backend-data",
    "gateway.key",
    "runtimes",
    "tot-chat-launcher-current",
  ]);
});

test("without a runtime record, engine files are left alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "tot-prune-"));
  const base = join(root, "tot-host");
  await mkdir(join(base, "releases/a"), { recursive: true });
  await mkdir(join(base, "backups/b"), { recursive: true });
  await pruneHostLeftovers({
    base,
    destination: join(base, "releases/a"),
  });
  assert.deepEqual(await readdir(join(base, "releases")), ["a"]);
});

test("an engine running from the host bundle never prunes bundled siblings", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-prune-bundle-"));
  t.after(async () => {
    const { rm } = await import("node:fs/promises");
    await rm(root, { recursive: true, force: true });
  });
  const base = join(root, "tot-host");
  const destination = join(base, "releases/current");
  for (const name of ["tot-chat", "other-resource"])
    await mkdir(join(destination, "runtime", name), { recursive: true });
  await pruneHostLeftovers({
    base,
    destination,
    runtime: { distribution: join(destination, "runtime/tot-chat") },
  });
  assert.deepEqual((await readdir(join(destination, "runtime"))).sort(), [
    "other-resource",
    "tot-chat",
  ]);
});
