import { runtimeSource } from "../src/runtime-source.ts";
export { runtimeSource } from "../src/runtime-source.ts";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";
import { execFileSync } from "node:child_process";

export async function stageDesktopSource(source: string, output: string): Promise<void> {
  await mkdir(output, { recursive: true });
  await cp(source, output, {
    recursive: true,
    filter: (path) => !/\.(?:ts|cts)$/.test(path) && !path.includes(`${sep}node_modules`),
  });
  if ((await readdir(source)).includes("service-screen.html")) {
    await cp(
      join(source, "../public/assets/tot-pebble-face.webp"),
      join(output, "service-tot.webp"),
    );
  }
  for (const name of await readdir(source)) {
    if (!/\.(?:ts|cts)$/.test(name) || name.endsWith(".d.ts")) continue;
    const target = name.replace(/\.(ts|cts)$/, (extension) =>
      extension === ".cts" ? ".cjs" : ".js",
    );
    const passkeyInstaller =
      name === "browser-input-preload.cts"
        ? runtimeSource(await readFile(join(source, "browser-passkey-bridge.ts"), "utf8")).replace(
            "export function installPasskeyBridge",
            "function installPasskeyBridge",
          ) + "\n"
        : "";
    await writeFile(
      join(output, target),
      passkeyInstaller +
        runtimeSource(
          (await readFile(join(source, name), "utf8"))
            .replaceAll("../src/shared/browser-transport.ts", "./browser-transport.ts")
            .replaceAll("../src/shared/browser-duplex.ts", "./browser-duplex.ts")
            .replaceAll("../src/shared/host-update.ts", "./host-update.ts")
            .replaceAll("../src/update-download.ts", "./update-download.ts")
            .replaceAll("../src/update-timing.ts", "./update-timing.ts")
            .replaceAll("../src/host-service.ts", "./host-service.ts")
            .replaceAll("../src/shared/json.ts", "./json.ts"),
        ),
    );
  }
  if ((await readdir(source)).includes("device-browser.ts")) {
    await writeFile(
      join(output, "browser-transport.js"),
      runtimeSource(await readFile(join(source, "../src/shared/browser-transport.ts"), "utf8")),
    );
    await writeFile(
      join(output, "browser-duplex.js"),
      runtimeSource(await readFile(join(source, "../src/shared/browser-duplex.ts"), "utf8")),
    );
  }
  if ((await readdir(source)).includes("host-update-progress.ts")) {
    await writeFile(
      join(output, "host-update.js"),
      runtimeSource(await readFile(join(source, "../src/shared/host-update.ts"), "utf8")),
    );
  }
  if ((await readdir(source)).includes("mac-update.ts")) {
    await writeFile(
      join(output, "update-download.js"),
      runtimeSource(await readFile(join(source, "../src/update-download.ts"), "utf8")),
    );
  }
  for (const [entry, shared, target] of [
    ["host-update-client.ts", "update-timing.ts", "update-timing.js"],
    ["service-supervisor.ts", "host-service.ts", "host-service.js"],
    ["verify-workbench.ts", "shared/json.ts", "json.js"],
  ]) {
    if ((await readdir(source)).includes(entry))
      await writeFile(
        join(output, target),
        runtimeSource(await readFile(join(source, "../src", shared), "utf8")),
      );
  }
  execFileSync(
    process.execPath,
    [
      "--experimental-vm-modules",
      fileURLToPath(new URL("./desktop-imports.ts", import.meta.url)),
      output,
    ],
    { stdio: "pipe" },
  );
  const metadata = JSON.parse(await readFile(join(output, "package.json"), "utf8"));
  if (metadata.dependencies)
    execFileSync(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["ci", "--omit=dev", "--omit=peer", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: output, stdio: "inherit" },
    );
}
