import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

test("development downloads accept only exact private push or manual-main run identities", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-snapshot-identity-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = await readFile(new URL("../scripts/install.sh", import.meta.url), "utf8");
  const cutoff = source.indexOf("    artifact_name=");
  assert.ok(cutoff > 0);
  const installer = join(directory, "install.sh");
  await writeFile(
    installer,
    source.slice(0, cutoff) +
      '\n    printf "ACCEPTED %s\\n" "$development_branch"\n    exit 0\n  fi\nfi\n',
  );
  await writeFile(
    join(directory, "uname"),
    '#!/bin/sh\ncase "$1" in -s) echo Darwin;; -m) echo arm64;; esac\n',
    { mode: 0o700 },
  );
  await writeFile(
    join(directory, "gh"),
    '#!/bin/sh\ncase "$1 $2" in "auth status") exit 0;; "api repos/hapwi/tot") echo 123;; "api repos/hapwi/tot/actions/runs/42") printf "%s\\n" "$FIXTURE_RUN_IDENTITY";; *) exit 1;; esac\n',
    { mode: 0o700 },
  );
  const commit = "a".repeat(40);
  const identity = (
    branch: string,
    event: string,
    status = "success",
    sha = commit,
    repository = "hapwi/tot",
  ) =>
    `${sha}|${branch}|completed|${status}|.github/workflows/development-mac.yml|${event}|hapwi/tot|${repository}|1`;
  const scenarios = [
    [identity("feat/tot-0.4.0-local-review", "push"), "feat/tot-0.4.0-local-review"],
    [identity("main", "workflow_dispatch"), "main"],
    ...[
      identity("main", "push"),
      identity("unreviewed", "workflow_dispatch"),
      identity("main", "workflow_dispatch", "failure"),
      identity("main", "workflow_dispatch", "success", "b".repeat(40)),
      identity("main", "workflow_dispatch", "success", commit, "other/tot"),
    ].map((value) => [value, null]),
  ];
  for (const [run, expected] of scenarios) {
    const result = spawnSync(
      "sh",
      [installer, "--version", "0.14.0", "--development-run", "42", "--commit", commit],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          FIXTURE_RUN_IDENTITY: run!,
        },
      },
    );
    assert.equal(result.status, expected ? 0 : 1, result.stderr);
    if (expected) assert.match(result.stdout, new RegExp(`ACCEPTED ${expected}`));
    else assert.match(result.stderr, /does not match the exact development workflow/);
  }
});
