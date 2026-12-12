import { legacyInstaller } from "./packaged-source-maps.ts";
import { build } from "vite/rolldown";
import { join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

// Runtime paths opened by name (outside the module graph). Keep the source checkout
// runnable with Node, and emit only JS references in the packaged host.
const runtimePaths = [
  "src/server.ts", "scripts/host-install.ts", "./shared-skills-cli.ts",
  "./theme-init.ts", "../public/push-worker.ts",
  "chat/browser-runtime.ts", "service-lease.ts", "shared/browser-transport.ts", "shared/browser-duplex.ts",
];

export async function compileHost(root: string, output: string, files: string[]) {
  const inputs = [
    "src/server.ts", "src/shared-skills-cli.ts", "src/chat/browser-runtime.ts",
    ...files.filter(name => name.startsWith("scripts/") && name.endsWith(".ts")),
  ];
  await build({
    cwd: root,
    input: inputs.map(name => "./" + name),
    platform: "node",
    external: id => !id.startsWith(".") && !id.startsWith("/"),
    plugins: [{
      name: "tot-runtime-paths",
      transform(code, id) {
        if (!id.endsWith(".ts")) return;
        for (const path of runtimePaths) code = code.replaceAll(`"${path}"`, `"${path.slice(0, -3)}.js"`);
        return code;
      },
    }],
    output: {
      dir: output, format: "es", minify: true, sourcemap: false,
      preserveModules: true, preserveModulesRoot: root, entryFileNames: "[name].js",
    },
  });
  await writeFile(join(output, "scripts/host-install.ts"), legacyInstaller);
  for (const file of ["src/theme-init.ts", "public/push-worker.ts", "public/app.ts"]) {
    await build({
      cwd: root, input: "./" + file, platform: "browser",
      output: { file: join(output, file.replace(/\.ts$/, ".js")), format: file === "public/app.ts" ? "es" : "iife", minify: true, sourcemap: false },
    });
  }
  // The two upstream skill examples are documentation requested by name, not executables.
  const examples = ["color-pair.tsx", "state-matrix.tsx"];
  const folder = "vendor/shadcn/assets/showcase";
  await mkdir(join(output, folder), { recursive: true });
  for (const name of examples)
    await writeFile(join(output, folder, name + ".txt"), await readFile(join(root, folder, name)));
}
