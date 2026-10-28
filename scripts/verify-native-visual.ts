import { constants } from "node:fs";
import { backendDirectory } from "./backend-source.ts";
import { copyFile, unlink, mkdtemp } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = new URL("../", import.meta.url);
const fixture = join(backendDirectory, "apps/server/src/mcp/toolkits/tot-visual-isolated.test.ts");
const output = await mkdtemp(join(tmpdir(), "tot-native-visual-"));
await copyFile(
  new URL("test/fixtures/backend/server/t3-native-visualization.ts", root),
  fixture,
  constants.COPYFILE_EXCL,
);
try {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      join(backendDirectory, "node_modules/.bin/vp"),
      ["test", "run", "src/mcp/toolkits/tot-visual-isolated.test.ts"],
      {
        cwd: join(backendDirectory, "apps/server"),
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
