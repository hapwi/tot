import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

test("importing native MCP entrypoints does not load the client SDK", () => {
  const fixture = `
    import { registerHooks } from "node:module";
    const resolved = [];
    registerHooks({ resolve(specifier, context, next) {
      if (specifier.startsWith("@modelcontextprotocol/client")) resolved.push(specifier);
      return next(specifier, context);
    } });
    await Promise.all([import("./src/app-connections.ts"), import("./src/office-tool.ts")]);
    process.stdout.write(JSON.stringify(resolved));
  `;
  const loaded = execFileSync(process.execPath, ["--input-type=module", "-e", fixture], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(loaded), []);
});
