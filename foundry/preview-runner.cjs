// Runs inside bubblewrap. Child processes inherit only the private preview environment.
const fs = require("node:fs");
const net = require("node:net");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const jobs = new Map();
const report = (id, event, value) => fs.writeSync(3, JSON.stringify({ id, event, value }) + "\n");
if (fs.existsSync("/runtime/node_modules")) {
  for (const name of fs.readdirSync("/runtime/node_modules")) {
    if (![".vite", ".vite-temp", ".cache"].includes(name))
      fs.symlinkSync("/runtime/node_modules/" + name, "/project/node_modules/" + name);
  }
}
function stop(id) {
  const job = jobs.get(id);
  if (job)
    try {
      process.kill(-job.child.pid, "SIGKILL");
    } catch {}
}
readline
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, action, command, port, hostname } = JSON.parse(line);
    if (action === "stop") return stop(id);
    const child = spawn("/bin/sh", ["-c", command], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...(hostname ? { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: hostname } : {}), ...(port ? { PORT: String(port) } : {}) },
    });
    const relay = port
      ? net.createServer((socket) => {
          const dest = net.connect(port, "127.0.0.1");
          dest.on("error", () => socket.destroy());
          socket.on("error", () => dest.destroy());
          socket.on("close", () => dest.destroy());
          dest.pipe(socket).pipe(dest);
        })
      : null;
    jobs.set(id, { child, relay });
    relay?.listen("/relay/" + id);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => report(id, "output", String(data).slice(-3000)));
    child.on("spawn", () => report(id, "started", null));
    child.on("error", (e) => report(id, "output", e.message));
    child.on("close", (code, signal) => {
      stop(id);
      relay?.close();
      jobs.delete(id);
      report(id, "exit", code ?? signal);
    });
  })
  .on("close", () => {
    for (const id of jobs.keys()) stop(id);
    process.exit(0);
  });
