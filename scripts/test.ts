import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { availableParallelism } from "node:os";

const unitOnly = process.argv.includes("--unit");
const checksOnly = process.argv.includes("--check");
if (unitOnly && checksOnly) {
  console.error("Choose either --unit or --check. Combining them would run nothing.");
  process.exit(1);
}

const workers = String(Math.min(3, availableParallelism()));
const manifest = ["--locked", "--manifest-path", "apps/rune/Cargo.toml"];
const failures: string[] = [];

function check(label: string, command: string, ...args: string[]) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, GOMAXPROCS: process.env.GOMAXPROCS ?? workers },
  });
  if (result.error) console.error(result.error.message);
  if (result.signal) {
    console.error(`${label} interrupted by ${result.signal}`);
    process.exit(1);
  }
  if (result.status !== 0) failures.push(label);
}

// Keep the large compilers and test processes out of one another's memory budgets.
if (!unitOnly) {
  check("Oxlint", "vp", "lint", "--deny-warnings", "--threads", workers);
  check("TypeScript", "tsc", "--noEmit");
  check("Backend", process.execPath, "scripts/typecheck-native.ts");
  check(
    "Rust Clippy",
    "cargo",
    "clippy",
    ...manifest,
    "--jobs",
    workers,
    "--lib",
    "--no-deps",
    "--",
    "-D",
    "warnings",
  );
  if (process.platform === "darwin") {
    check(
      "Swift",
      "apps/native/Tools/xcodebuild.sh",
      "-project",
      "apps/native/Tot.xcodeproj",
      "-scheme",
      "Tot iOS",
      "-destination",
      "generic/platform=iOS Simulator",
      "-jobs",
      workers,
      "CODE_SIGNING_ALLOWED=NO",
      "build",
    );
  } else {
    console.log("Swift build skipped. Requires macOS and Xcode.");
  }
}
if (!checksOnly) {
  const files = readdirSync("test")
    .filter((name) => name.endsWith(".test.ts"))
    .sort();
  check(
    "Node tests",
    process.execPath,
    "--test",
    "--test-concurrency=" + workers,
    ...files.map((file) => join("test", file)),
  );
  if (!unitOnly) {
    check(
      "Rune tests",
      "cargo",
      "test",
      ...manifest,
      "--jobs",
      workers,
      "--lib",
      "--",
      "--test-threads=" + workers,
    );
  }
}
if (failures.length) {
  console.error("\nFailed checks — " + failures.join(", "));
  process.exitCode = 1;
} else console.log("\nAll selected checks passed.");
