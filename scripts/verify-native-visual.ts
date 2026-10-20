import { chatRuntimeArtifact } from "../src/shared/runtime-artifact.ts";
import { readFile, copyFile, unlink, mkdtemp } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = new URL("../", import.meta.url);
const artifact = chatRuntimeArtifact(
  await readFile(new URL("out/tot-chat-artifact.json", root), "utf8"),
);
const fixture = join(
  artifact.sourceDirectory,
  "apps/server/src/mcp/toolkits/tot-visual-isolated.test.ts",
);
const output = await mkdtemp(join(tmpdir(), "tot-native-visual-"));
await copyFile(new URL("vendor/tot-chat/tests/server/t3-native-visualization.ts", root), fixture);
try {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      join(artifact.sourceDirectory, "node_modules/.bin/vp"),
      ["test", "run", "src/mcp/toolkits/tot-visual-isolated.test.ts"],
      {
        cwd: join(artifact.sourceDirectory, "apps/server"),
        stdio: "inherit",
        env: {
          ...process.env,
          TOT_VISUAL_CHECK_DIR: output,
          TOT_CHAT_GATEWAY_URL: "",
          TOT_CHAT_INSTRUCTIONS_FILE: "",
        },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Native visualization check exited ${code}.`)),
    );
  });
  console.log(`Native published example and reference: ${output}`);
} finally {
  await unlink(fixture);
}
