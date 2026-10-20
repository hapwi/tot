import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const executable = process.argv[2];
const pin = JSON.parse(
  readFileSync(new URL("../src/provider/codex-pin.json", import.meta.url), "utf8"),
) as { executableSha256: string; version: string };
if (
  !executable ||
  createHash("sha256").update(readFileSync(executable)).digest("hex") !== pin.executableSha256
)
  throw new Error("Pass the exact pinned Codex executable.");
const temporary = mkdtempSync(join(tmpdir(), "tot-codex-contracts-"));
const output = resolve("src/provider/generated");
const names = [
  "InitializeParams",
  "InitializeResponse",
  ...[
    "ModelReroutedNotification",
    "ServerRequestResolvedNotification",
    "TurnStartedNotification",
    "ItemStartedNotification",
    "ItemCompletedNotification",
    "AgentMessageDeltaNotification",
    "TurnPlanUpdatedNotification",
    "TurnCompletedNotification",
    "CommandExecutionRequestApprovalParams",
    "FileChangeRequestApprovalParams",
    "ToolRequestUserInputParams",
  ].map((name) => `v2/${name}`),
  ...[
    "GetAccount",
    "LoginAccount",
    "ModelList",
    "ThreadRead",
    "ThreadStart",
    "ThreadResume",
    "TurnStart",
    "TurnSteer",
    "TurnInterrupt",
  ].flatMap((name) => [`v2/${name}Params`, `v2/${name}Response`]),
];
try {
  execFileSync(executable, ["app-server", "generate-ts", "--experimental", "--out", temporary], {
    stdio: "pipe",
  });
  const copied = new Set<string>();
  function copy(name: string): void {
    const source = resolve(temporary, `${name}.ts`);
    if (!source.startsWith(temporary + "/") || copied.has(source)) return;
    copied.add(source);
    const text = readFileSync(source, "utf8");
    for (const match of text.matchAll(/from "([^"]+)"/g))
      copy(relative(temporary, resolve(dirname(source), match[1])));
    const target = join(output, relative(temporary, source));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  for (const name of names) copy(name);
  writeFileSync(
    join(output, "SOURCE.json"),
    JSON.stringify(
      {
        generator: "codex app-server generate-ts --experimental",
        version: pin.version,
        executableSha256: pin.executableSha256,
        roots: names,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
