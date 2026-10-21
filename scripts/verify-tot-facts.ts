import { chatRuntimeArtifact } from "../src/shared/runtime-artifact.ts";
import { readFile, copyFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const artifact = chatRuntimeArtifact(
  await readFile(new URL("out/tot-chat-artifact.json", root), "utf8"),
);
const fixture = join(
  artifact.sourceDirectory,
  "apps/server/src/orchestration-v2/tot-fact-isolated.test.ts",
);
await copyFile(new URL("vendor/tot-chat/tests/server/tot-facts.ts", root), fixture);
try {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      join(artifact.sourceDirectory, "node_modules/.bin/vp"),
      ["test", "run", "src/orchestration-v2/tot-fact-isolated.test.ts"],
      { cwd: join(artifact.sourceDirectory, "apps/server"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Tot fact check exited ${code}.`)),
    );
  });
} finally {
  await unlink(fixture);
}
