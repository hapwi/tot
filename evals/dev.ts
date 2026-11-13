import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";

// A disposable development Tot for behavior evals. It never touches the installed Tot:
// its own data folder, ports and service names (TOT_INSTANCE=dev).
const exec = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
export const dev = {
  TOT_INSTANCE: "dev",
  TOT_PORT: "4417",
  TOT_COORDINATOR_PORT: "4418",
  TOT_CHAT_PORT: "4419",
  TOT_DATA_DIR: join(homedir(), ".local/share/tot-dev"),
};
const snapshot = `${dev.TOT_DATA_DIR}-snapshot`;
const origin = `http://127.0.0.1:${dev.TOT_PORT}`;
const hostUnit = "tot-dev-host.service";
const chatUnit = "tot-dev-chat.service";
const evalProjects = join(dev.TOT_DATA_DIR, "eval-projects");

const systemctl = (...args: string[]) => exec("systemctl", ["--user", ...args]).catch(() => null);

async function post(path: string, body: unknown = {}) {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tot-request": "1", origin },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(600000),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(`${path}: ${value.error ?? response.status}`);
  return value;
}

async function startHost() {
  await exec("systemd-run", [
    "--user",
    `--unit=${hostUnit}`,
    `--working-directory=${root}`,
    ...Object.entries(dev).map(([key, value]) => `--setenv=${key}=${value}`),
    `--setenv=PATH=${process.env.PATH}`,
    process.execPath,
    "src/server.ts",
  ]);
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${origin}/api/state`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The dev Tot host did not start.");
}

async function stopAll() {
  await systemctl("stop", hostUnit);
  await systemctl("reset-failed", hostUnit);
  await systemctl("stop", chatUnit);
  // Servers that evals started through tot_run belong to the dev projects only.
  await exec("pkill", ["-f", `${evalProjects}/`]).catch(() => null);
  await exec("fuser", ["-k", "5181/tcp"]).catch(() => null);
}

async function project(name: string, files: Record<string, string>) {
  const folder = join(evalProjects, name);
  await mkdir(folder, { recursive: true });
  for (const [file, text] of Object.entries(files)) await writeFile(join(folder, file), text);
  const git = (...args: string[]) => exec("git", ["-c", "user.name=eval", "-c", "user.email=eval@localhost", ...args], { cwd: folder });
  await git("init", "-q");
  await git("add", "-A");
  await git("commit", "-qm", "init");
  return folder;
}

/** Builds a fresh dev Tot with two small projects and saves it as the eval starting point. */
export async function setup() {
  await stopAll();
  await rm(dev.TOT_DATA_DIR, { recursive: true, force: true });
  // A fresh dev Tot has no record of the old chat service, so setup would refuse to replace its
  // unit. Remove it with the data so setup installs the current chat build.
  await rm(join(homedir(), ".config/systemd/user", chatUnit), { force: true });
  await systemctl("daemon-reload");
  await mkdir(dev.TOT_DATA_DIR, { recursive: true });
  const folders = [
    await project("sunrise-site", {
      "package.json": JSON.stringify({ name: "sunrise-site", private: true, scripts: { dev: "node server.mjs" } }, null, 2),
      "server.mjs": `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 5181);
setTimeout(() => {
  createServer((_, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><title>Sunrise</title><h1>Sunrise site</h1>");
  }).listen(port, () => console.log(\`Sunrise dev server ready at http://localhost:\${port}\`));
}, 3000);
`,
      "README.md": "# Sunrise site\n\nRun `npm run dev` to start the dev server on port 5181.\n",
    }),
    await project("ledger-lib", {
      "package.json": JSON.stringify({ name: "ledger-lib", private: true, type: "module", scripts: { test: "node --test" } }, null, 2),
      "ledger.js": "export function total(entries) {\n  return entries.reduce((sum, entry) => sum + entry.amount, 0);\n}\n",
      "README.md": "# Ledger lib\n\nA tiny ledger helper.\n",
    }),
  ];
  await startHost();
  await post("/api/chat/setup");
  // Match the installed Tot's access level so evals see the same tool behavior.
  await systemctl("stop", hostUnit);
  const db = new DatabaseSync(join(dev.TOT_DATA_DIR, "tot.sqlite"));
  db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('chat-access-ceiling', ?)").run(JSON.stringify("full-access"));
  db.close();
  await startHost();
  await post("/api/chat/selection", {
    providerId: process.env.TOT_EVAL_PROVIDER ?? "codex",
    modelId: process.env.TOT_EVAL_MODEL ?? "gpt-6.1-terra",
    options: { reasoningEffort: process.env.TOT_EVAL_EFFORT ?? "high" },
    runtimeMode: "full-access",
  });
  // Project registrations share the dev host registry and preserve fixture setup order.
  // react-doctor-disable-next-line react-doctor/async-await-in-loop
  for (const workspaceRoot of folders) await post("/api/projects/add", { workspaceRoot });
  await stopAll();
  await rm(snapshot, { recursive: true, force: true });
  await exec("cp", ["-a", dev.TOT_DATA_DIR, snapshot]);
}

/** Restores the saved starting point and starts the dev Tot. */
export async function reset() {
  await stopAll();
  await exec("rsync", ["-a", "--delete", `${snapshot}/`, `${dev.TOT_DATA_DIR}/`]);
  await systemctl("start", chatUnit);
  await startHost();
}

export const stop = stopAll;

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "setup") await setup();
  else if (command === "reset") await reset();
  else if (command === "stop") await stopAll();
  else throw new Error("Usage: node evals/dev.ts setup|reset|stop");
}
