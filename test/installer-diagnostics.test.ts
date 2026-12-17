import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { hostInstallerError, saveInstallerDiagnostic } from "./fixtures/desktop-contracts/host-update-progress.ts";

test("coded Node errors and DOM exceptions retain the cause instead of the version footer", () => {
  for (const [line, expected] of [
    ["Error [ERR_SQLITE_ERROR]: database is locked", "database is locked"],
    [
      "DOMException [TimeoutError]: The operation was aborted due to timeout",
      "The operation was aborted due to timeout",
    ],
    [
      "TypeError [ERR_INVALID_ARG_TYPE]: Invalid argument at /private/user/file.ts:12",
      "Invalid argument at …",
    ],
  ]) {
    const error = hostInstallerError({
      stderr: `${line}\n    at privateFrame\n\nNode.js v24.22.1\n`,
    });
    assert.equal(error.message, expected);
  }
  assert.doesNotMatch(hostInstallerError({ stderr: "Node.js v24.22.1\n" }).message, /v24/);
});

test("a real installer-runtime SQLite exception produces an actionable error", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import {DatabaseSync} from "node:sqlite"; new DatabaseSync(":memory:").exec("SELECT * FROM missing_installer_table");',
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Node\.js v/);
  assert.equal(
    hostInstallerError({ stderr: child.stderr }).message,
    "no such table: missing_installer_table",
  );
});

test("installer diagnostics preserve stderr privately and leave the original failure available", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tot-installer-diagnostic-test-"));
  try {
    const original = {
      code: 1,
      stderr: "Error [ERR_SQLITE_ERROR]: database is locked\nNode.js v24.22.1\n",
      stdout: "preparation\n",
    };
    const file = await saveInstallerDiagnostic(directory, original);
    const saved = JSON.parse(await readFile(file, "utf8"));
    assert.equal(saved.stderr, original.stderr);
    assert.equal(saved.stdout, original.stdout);
    assert.equal(saved.code, 1);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(join(directory, "installer-diagnostics"))).mode & 0o777, 0o700);
    assert.equal(hostInstallerError(original).cause, original);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
