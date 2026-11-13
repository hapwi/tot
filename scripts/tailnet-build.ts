import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Compile only; never starts a node or joins a tailnet. Go modules are pinned in go.mod/go.sum. */
export function buildTailnet(root: string, output: string) {
  mkdirSync(dirname(output), { recursive: true });
  execFileSync(
    process.env.TOT_GO_BINARY || "go",
    ["build", "-mod=readonly", "-trimpath", "-ldflags=-s -w", "-o", output, "."],
    {
      cwd: resolve(root, "network/tailnet"),
      stdio: "inherit",
      env: { ...process.env, CGO_ENABLED: "0" },
    },
  );
  const modules = execFileSync(
    process.env.TOT_GO_BINARY || "go",
    [
      "list",
      "-mod=readonly",
      "-deps",
      "-f",
      "{{if .Module}}{{.Module.Path}}@{{.Module.Version}}|{{.Module.Dir}}{{end}}",
      ".",
    ],
    {
      cwd: resolve(root, "network/tailnet"),
      encoding: "utf8",
      env: { ...process.env, CGO_ENABLED: "0" },
    },
  );
  const notices = [...new Set(modules.trim().split("\n"))]
    .filter(Boolean)
    .sort()
    .flatMap((entry) => {
      const [name, directory] = entry.split("|");
      if (!directory) return [];
      return readdirSync(directory)
        .filter((file) => /^(LICENSE|COPYING|NOTICE)(\.|$)/i.test(file))
        .map((file) => `${name} / ${file}\n\n${readFileSync(resolve(directory, file), "utf8")}\n`);
    });
  const goRoot = execFileSync(process.env.TOT_GO_BINARY || "go", ["env", "GOROOT"], {
    encoding: "utf8",
  }).trim();
  notices.push(`Go runtime\n\n${readFileSync(resolve(goRoot, "LICENSE"), "utf8")}\n`);
  writeFileSync(resolve(dirname(output), "Tailscale-NOTICES.txt"), notices.join("\n"));
}
if (process.argv[1] === import.meta.filename)
  buildTailnet(resolve(import.meta.dirname, ".."), resolve(process.argv[2] ?? "out/tot-tailnet"));
