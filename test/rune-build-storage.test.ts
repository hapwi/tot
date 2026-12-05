import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";

// Exercise the script as workers do without building the crate or running the app.
test("Rune development run and test share Cargo's checkout cache", (t) => {
  const bin = mkdtempSync(join(tmpdir(), "tot-cargo-fixture-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, "cargo"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  const cargo = (action: string, custom?: string) => {
    const output = execFileSync(
      process.execPath,
      ["scripts/desktop-rune.ts", action, "--", "needle"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          TOT_RUNE_TARGET_DIR: custom,
        },
      },
    );
    return output.trim().split("\n");
  };
  const manifest = resolve("apps/rune/Cargo.toml");
  const target = resolve("apps/rune/target");
  assert.deepEqual(cargo("run"), [
    "run",
    "--locked",
    "--manifest-path",
    manifest,
    "--target-dir",
    target,
    "--bin",
    "tot-rune",
    "--",
    "needle",
  ]);
  assert.deepEqual(cargo("test"), [
    "test",
    "--locked",
    "--manifest-path",
    manifest,
    "--target-dir",
    target,
    "needle",
  ]);
  assert.deepEqual(cargo("test", bin), [
    "test",
    "--locked",
    "--manifest-path",
    manifest,
    "--target-dir",
    bin,
    "needle",
  ]);
});
