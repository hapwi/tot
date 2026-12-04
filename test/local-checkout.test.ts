import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalRepository, lookupNamedProject } from "../src/chat/local-checkout.ts";

test("an unregistered named checkout resolves to its verified origin, not a similarly named project", (t) => {
  const home = mkdtempSync(join(tmpdir(), "tot-local-checkout-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const parent = join(home, "github");
  const checkout = (folder: string, origin: string) => {
    mkdirSync(join(parent, folder, ".git"), { recursive: true });
    writeFileSync(
      join(parent, folder, ".git", "config"),
      `[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@github.com:other/fork.git\n[remote "origin"]\n\turl = ${origin}\n`,
    );
  };
  checkout("yogi-tot-checker", "https://github.com/firecrawl/yoji.git");
  checkout("t3-tot-checker", "https://user:secret@github.com/pingdotgg/t3code.git");
  mkdirSync(join(home, "elsewhere", "t3-tot-checker"), { recursive: true });
  const catalog = [
    {
      id: "yogi",
      title: "yogi-tot-checker",
      workspaceRoot: join(parent, "yogi-tot-checker"),
      repositoryIdentity: { canonicalKey: "github.com/firecrawl/yoji" },
    },
  ];

  const byName = lookupNamedProject("T3 Tot Checker", catalog, { local: true });
  assert.deepEqual(byName, {
    registered: [],
    localCheckouts: [
      {
        path: join(parent, "t3-tot-checker"),
        folder: "t3-tot-checker",
        repository: "github.com/pingdotgg/t3code",
        registeredProjectId: null,
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(byName), /secret/);
  assert.deepEqual(
    lookupNamedProject(join(parent, "t3-tot-checker"), catalog, { local: true }),
    byName,
  );
  // Only direct children of folders that already hold registered projects are read.
  assert.deepEqual(
    lookupNamedProject(join(home, "elsewhere", "t3-tot-checker"), catalog, { local: true })
      .localCheckouts,
    [],
  );
  assert.deepEqual(
    lookupNamedProject("T3 Tot Checker", catalog, { local: false }).localCheckouts,
    [],
  );
  const yogi = lookupNamedProject("firecrawl/yoji", catalog, { local: true });
  assert.deepEqual(
    yogi.registered.map(({ id }) => id),
    ["yogi"],
  );
  assert.deepEqual(
    lookupNamedProject("yogi tot checker", catalog, { local: true }).localCheckouts,
    [
      {
        path: join(parent, "yogi-tot-checker"),
        folder: "yogi-tot-checker",
        repository: "github.com/firecrawl/yoji",
        registeredProjectId: "yogi",
      },
    ],
  );
  assert.equal(
    canonicalRepository("ssh://git@github.com:22/Owner/Repo.git/"),
    "github.com/owner/repo",
  );
});
