import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const focused: string[] = JSON.parse(
  readFileSync(new URL("./focused-tests.json", import.meta.url), "utf8"),
);
if (process.argv.includes("--list")) console.log(focused.join("\n"));
else {
  for (const files of [
    ...(process.argv.includes("--focused") ? [] : [["test/milestone.test.ts"]]),
    focused,
  ]) {
    const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
