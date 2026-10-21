import { accessSync, constants, realpathSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { join, dirname, delimiter, basename } from "node:path";
export function installedCodex(command = "codex") {
  const paths = command.includes("/")
    ? [command]
    : (process.env.PATH ?? "").split(delimiter).map((directory) => join(directory, command));
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK);
      let executable = realpathSync(path);
      if (basename(executable) === "mise" && basename(path) === "codex")
        executable = realpathSync(
          execFileSync(executable, ["which", "codex"], {
            encoding: "utf8",
            timeout: 10000,
            stdio: ["ignore", "pipe", "ignore"],
          }).trim(),
        );
      if (!executable.endsWith(".js")) return executable;
      const name = `@openai/codex-${process.platform}-${process.arch}`;
      const require = createRequire(executable);
      let vendor;
      try {
        vendor = join(dirname(require.resolve(`${name}/package.json`)), "vendor");
      } catch {
        vendor = join(dirname(executable), "..", "vendor");
      }
      const triple =
        process.platform === "linux" && process.arch === "x64"
          ? "x86_64-unknown-linux-musl"
          : process.platform === "darwin" && process.arch === "arm64"
            ? "aarch64-apple-darwin"
            : process.platform === "darwin" && process.arch === "x64"
              ? "x86_64-apple-darwin"
              : null;
      if (triple && existsSync(join(vendor, triple, "bin/codex")))
        return realpathSync(join(vendor, triple, "bin/codex"));
    } catch {
      /* Continue through the configured executable search path. */
    }
  }
  throw new Error(
    "No compatible installed Codex CLI was found. Tot does not install or upgrade providers.",
  );
}
