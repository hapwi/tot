import type { Store } from "./store.ts";
import { isRecord, errorMessage } from "./shared/json.ts";
import { serviceName } from "./host-service.ts";
import type { EnvironmentDescriptor } from "./shared/settings.ts";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createWriteStream, type PathLike } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { createServer } from "node:net";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadableStream } from "node:stream/web";

const run = promisify(execFile);
const pin: {
  version: string;
  releaseCommit: string;
  platform: string;
  arch: string;
  archive: string;
  archiveSha256: string;
  checksumsSha256: string;
} = JSON.parse(await readFile(new URL("./runtime-pin.json", import.meta.url), "utf8"));
const unit = serviceName("tot-coordinator-t3.service");
const marker = "# Tot managed coordinator T3 v1";
const options = { timeout: 15000, maxBuffer: 1024 * 1024 };
const quote = (value: string) => {
  if (
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error("Unsupported managed runtime path.");
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$")}"`;
};
const hash = (bytes: string | NodeJS.ArrayBufferView<ArrayBufferLike> | NonSharedBuffer) =>
  createHash("sha256").update(bytes).digest("hex");
const childEnvironment = () =>
  Object.fromEntries(
    Object.entries({
      HOME: homedir(),
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    }).filter(([, value]) => value !== undefined),
  );

async function download(url: string | URL | Request, destination: PathLike, limit: number) {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(180000) });
  if (
    !response.ok ||
    !(response.body instanceof ReadableStream) ||
    new URL(response.url).protocol !== "https:"
  )
    throw new Error(`The pinned T3 download failed (${response.status}).`);
  let size = 0;
  const digest = createHash("sha256");
  await pipeline(
    Readable.fromWeb(response.body),
    new Transform({
      transform(bytes, encoding, done) {
        size += bytes.length;
        if (size > limit) {
          done(new Error("The pinned T3 download exceeded its size limit."));
          return;
        }
        digest.update(bytes);
        done(null, bytes);
      },
    }),
    createWriteStream(destination, { flags: "wx", mode: 0o600 }),
  );
  return digest.digest("hex");
}

export class ManagedRuntime {
  store;
  directory;
  installing: Promise<Awaited<ReturnType<ManagedRuntime["provision"]>>> | null;

  constructor(store: Store, directory: string) {
    this.store = store;
    this.directory = resolve(directory);
    this.installing = null;
  }
  install() {
    this.installing ??= this.provision().finally(() => {
      this.installing = null;
    });
    return this.installing;
  }
  async provision() {
    if (process.platform !== pin.platform || process.arch !== pin.arch)
      throw new Error(
        "The pinned Tot coordinator currently supports Linux x64. The Mac app remains a remote client.",
      );
    const runtimeRoot = join(this.directory, "runtime");
    await mkdir(runtimeRoot, { recursive: true, mode: 0o700 });
    const versionRoot = join(runtimeRoot, `t3-${pin.version}-${pin.archiveSha256.slice(0, 12)}`);
    let identity:
      | (typeof pin & {
          executable: string;
          executableSha256: string;
          versionOutput: string;
          serveHelp: string;
          installedAt: string;
        })
      | undefined;
    try {
      identity = JSON.parse(await readFile(join(versionRoot, "tot-runtime.json"), "utf8"));
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
    if (!identity) {
      try {
        await lstat(versionRoot);
        throw new Error("An incomplete or unrelated runtime directory was preserved.");
      } catch (error) {
        if (!isRecord(error) || error.code !== "ENOENT") throw error;
      }
      const staging = await mkdtemp(join(runtimeRoot, ".install-"));
      const base = `https://github.com/pingdotgg/t3code/releases/download/v${pin.version}`;
      const checksumsPath = join(staging, "SHA256SUMS");
      if ((await download(`${base}/SHA256SUMS`, checksumsPath, 65536)) !== pin.checksumsSha256)
        throw new Error("The pinned upstream checksum file changed. No runtime was installed.");
      const checksums = await readFile(checksumsPath, "utf8");
      const entry = checksums
        .split("\n")
        .find((line) => line.trim().split(/\s+/).at(-1)?.replace(/^\*/, "") === pin.archive);
      if (entry?.split(/\s+/)[0] !== pin.archiveSha256)
        throw new Error("The upstream archive checksum does not match Tot’s pin.");
      const archive = join(staging, pin.archive);
      if (
        (await download(`${base}/${pin.archive}`, archive, 120 * 1024 * 1024)) !== pin.archiveSha256
      )
        throw new Error("The pinned T3 archive failed SHA-256 verification.");
      const listing = (await run("tar", ["-tzf", archive], options)).stdout.trim().split("\n");
      if (
        !listing.length ||
        listing.length > 5000 ||
        listing.some(
          (path) =>
            path.startsWith("/") ||
            path.split("/").includes("..") ||
            [...path].some((character) => character.charCodeAt(0) < 32),
        )
      )
        throw new Error("The T3 archive contains unsupported paths.");
      const verbose = (await run("tar", ["-tvzf", archive], options)).stdout.trim().split("\n");
      if (verbose.some((line) => !["-", "d"].includes(line[0])))
        throw new Error("The pinned archive contains links or unsupported entry types.");
      const contents = join(staging, "contents");
      await mkdir(contents, { mode: 0o700 });
      await run(
        "tar",
        ["--no-same-owner", "--no-same-permissions", "-xzf", archive, "-C", contents],
        options,
      );
      const candidate = listing.filter((path) => /(?:^|\/)t3$/.test(path));
      if (candidate.length !== 1)
        throw new Error("The pinned archive has no unique t3 executable.");
      const binary = resolve(contents, candidate[0]);
      if (!(await lstat(binary)).isFile() || !(await realpath(binary)).startsWith(contents + "/"))
        throw new Error("The T3 executable is not an owned regular file.");
      const bytes = await readFile(binary);
      if (
        bytes.subarray(0, 4).toString("hex") !== "7f454c46" ||
        bytes[4] !== 2 ||
        bytes.readUInt16LE(18) !== 62
      )
        throw new Error("The pinned executable is not Linux x64 ELF.");
      await chmod(binary, 0o500);
      const [versionRun, helpRun] = await Promise.all([
        run(binary, ["--version"], { ...options, env: childEnvironment() }),
        run(binary, ["serve", "--help"], { ...options, env: childEnvironment() }),
      ]);
      const version = versionRun.stdout.trim();
      const help = helpRun.stdout;
      if (
        !version.includes(pin.version) ||
        !["--base-dir", "--host", "--port"].every((flag) => help.includes(flag))
      )
        throw new Error("The pinned runtime does not advertise the required serve interface.");
      identity = {
        ...pin,
        executable: candidate[0],
        executableSha256: hash(bytes),
        versionOutput: version,
        serveHelp: help,
        installedAt: new Date().toISOString(),
      };
      await writeFile(
        join(contents, "tot-runtime.json"),
        JSON.stringify(identity, null, 2) + "\n",
        { mode: 0o400, flag: "wx" },
      );
      await rename(contents, versionRoot);
    }
    const binary = resolve(versionRoot, identity.executable);
    if (
      identity.version !== pin.version ||
      identity.archiveSha256 !== pin.archiveSha256 ||
      hash(await readFile(binary)) !== identity.executableSha256
    )
      throw new Error("The installed managed runtime identity changed.");
    const existing = this.store.get("managed-runtime");
    if (existing && (existing.version !== pin.version || existing.executable !== binary))
      throw new Error(
        "The current managed runtime requires an explicit quiescent upgrade. It was preserved.",
      );
    const baseDir = join(runtimeRoot, "coordinator-data");
    const workspace = join(runtimeRoot, "coordinator-workspace");
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const port = existing
      ? new URL(existing.endpoint).port
      : (process.env.TOT_COORDINATOR_PORT ?? "4318");
    const endpoint = `http://127.0.0.1:${port}`;
    if (!existing)
      await new Promise((done, reject) => {
        const probe = createServer();
        probe.once("error", () =>
          reject(
            new Error(
              `The managed coordinator port ${port} is occupied. No existing listener was changed.`,
            ),
          ),
        );
        probe.listen(Number(port), "127.0.0.1", () => probe.close(done));
      });
    const configHome = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
    const unitPath = join(configHome, "systemd/user", unit);
    const env = existing?.environment ?? childEnvironment();
    const text = `${marker}\n[Unit]\nDescription=Tot managed coordinator T3\n\n[Service]\nType=simple\nWorkingDirectory=${workspace.replaceAll("%", "%%")}\nExecStart=/usr/bin/env -i ${Object.entries(
      env,
    )
      .map(([key, value]) => quote(`${key}=${value}`))
      .join(
        " ",
      )} ${[binary, "serve", "--base-dir", baseDir, "--host", "127.0.0.1", "--port", String(port)].map(quote).join(" ")}\nRestart=on-failure\nRestartSec=3\nUMask=0077\n\n[Install]\nWantedBy=default.target\n`;
    const shown = (
      await run(
        "systemctl",
        [
          "--user",
          "show",
          unit,
          "-p",
          "LoadState",
          "-p",
          "FragmentPath",
          "-p",
          "DropInPaths",
          "-p",
          "MainPID",
        ],
        options,
      )
    ).stdout;
    const state = Object.fromEntries(
      shown
        .trim()
        .split("\n")
        .map((line) => {
          const i = line.indexOf("=");
          return [line.slice(0, i), line.slice(i + 1)];
        }),
    );
    if (
      state.DropInPaths ||
      !["loaded", "not-found"].includes(state.LoadState) ||
      (state.FragmentPath && state.FragmentPath !== unitPath)
    )
      throw new Error("An unrelated or customized managed coordinator unit was preserved.");
    let old;
    try {
      old = await readFile(unitPath, "utf8");
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
    if (old && old !== text)
      throw new Error(
        "The existing coordinator unit differs from the owned installation. It was preserved.",
      );
    if (!old) {
      await mkdir(join(configHome, "systemd/user"), { recursive: true });
      await writeFile(unitPath, text, { mode: 0o600, flag: "wx" });
      await run("systemctl", ["--user", "daemon-reload"], options);
    }
    this.store.set("managed-runtime", {
      ...existing,
      version: pin.version,
      archiveSha256: pin.archiveSha256,
      executable: binary,
      executableSha256: identity.executableSha256,
      baseDir,
      workspace,
      endpoint,
      unit,
      unitPath,
      environment: env,
      phase: "starting",
    });
    await run("systemctl", ["--user", "enable", unit], options);
    await run("systemctl", ["--user", "start", unit], options);
    let error;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        return await this.observe();
      } catch (failure) {
        error = failure;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw error;
  }
  async observe() {
    const saved = this.store.get("managed-runtime");
    if (!saved) throw new Error("Install the Tot-managed runtime first.");
    try {
      const response = await fetch(new URL("/.well-known/t3/environment", saved.endpoint), {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      const descriptor: EnvironmentDescriptor = await response.json();
      if (
        !response.ok ||
        !descriptor.environmentId ||
        descriptor.serverVersion !== pin.version ||
        descriptor.orchestrationProtocolVersion !== 2 ||
        (saved.environmentId && saved.environmentId !== descriptor.environmentId) ||
        descriptor.environmentId === this.store.get("connection")?.environmentId
      )
        throw new Error("The managed runtime descriptor does not match its pinned identity.");
      const pid = Number(
        (
          await run("systemctl", ["--user", "show", unit, "-p", "MainPID", "--value"], options)
        ).stdout.trim(),
      );
      const proc = `/proc/${pid}`;
      if (!pid || (await realpath(`${proc}/exe`)) !== (await realpath(saved.executable)))
        throw new Error("The managed process does not match the installed executable.");
      const args = (await readFile(`${proc}/cmdline`, "utf8")).split("\0");
      if (
        args[args.indexOf("--base-dir") + 1] !== saved.baseDir ||
        args[args.indexOf("--host") + 1] !== "127.0.0.1" ||
        args[args.indexOf("--port") + 1] !== new URL(saved.endpoint).port
      )
        throw new Error("The managed process arguments changed.");
      const ready = {
        ...saved,
        environmentId: descriptor.environmentId,
        pid,
        descriptor,
        phase: "ready",
        error: null,
        observedAt: new Date().toISOString(),
      };
      this.store.set("managed-runtime", ready);
      return ready;
    } catch (error) {
      this.store.set("managed-runtime", {
        ...saved,
        phase: "unavailable",
        error: errorMessage(error),
      });
      throw error;
    }
  }
}
