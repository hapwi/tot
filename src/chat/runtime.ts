import { verifyHeldBuildSource } from "../shared/held-build-source.ts";
import { HostUpdateBusyError } from "../shared/host-update.ts";
import {
  blockingUpdateDecision,
  canRetainUpdateInput,
  ProviderSessionUpdatePending,
  updateDecisionError,
  updatePauseRuns,
  updateSendUnconfirmed,
} from "./update-pause.ts";
import { sourceIdentity } from "../source-identity.ts";
import {
  serviceFile,
  supervisorDirectory,
  supervisorSpecText,
  serviceStart,
  serviceStop,
  serviceReload,
  serviceStatus,
  serviceStoppedAfterInterrupt,
  launchAgent,
} from "../host-service.ts";
import { HapstackUpdates } from "../hapstack-updates.ts";
import { writeSessionInstructions } from "./session-instructions.ts";
import { snapshotChatBridge, snapshotChatLauncher } from "./bridge-snapshot.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile, mkdir, cp, rename, readlink, realpath } from "node:fs/promises";
import { delimiter, join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { T3ChatClient } from "./t3-client.ts";
import { providerInstructions } from "../provider/instructions.ts";
import type { Store } from "../store.ts";
import { errorMessage, isRecord, parseJson } from "../shared/json.ts";
import {
  chatRuntimeArtifact,
  runtimeManifest,
  type RuntimeManifest,
} from "../shared/runtime-artifact.ts";
import type { ChatProviderSession, ChatRuntimeRecord, InputReceipt } from "../shared/settings.ts";

const exec = promisify(execFile);
const unit = "tot-chat.service";
const marker = "# Tot Chat owned backend v1";

// Pre-fix Grok hosts can report a killed command as live indefinitely. An
// upgrade must be able to prove the stop using the old host's own records.
async function confirmedGrokStops(
  client: T3ChatClient,
  threadId: string,
  tasks: readonly { kind: string; taskId: string }[],
) {
  if (!tasks.every(task => task.kind === "command" && task.taskId)) return false;
  const p = await client.request("orchestration.getThreadProjection", { threadId });
  if (p.thread.id !== threadId || !p.providerSessions.length ||
    p.providerSessions.some(session => session.status !== "stopped") ||
    p.providerThreads.some(thread => thread.pendingBackgroundTasks?.length) ||
    p.runs.some(run => !["completed", "failed", "interrupted", "cancelled"].includes(run.status)) ||
    p.runtimeRequests.some(request => request.status === "pending")) return false;
  for (const { taskId } of tasks) {
    const commands = p.turnItems.filter(item => item.type === "command_execution" &&
      item.nativeItemRef?.driver === "grok" && item.nativeItemRef.nativeId === taskId);
    const command = commands[0];
    if (commands.length !== 1 || !command?.providerThreadId || command.status !== "running") return false;
    const kill = p.turnItems.find(item => item.type === "dynamic_tool" &&
      item.providerThreadId === command.providerThreadId && item.nativeItemRef?.driver === "grok" &&
      item.ordinal > command.ordinal && item.status === "completed" &&
      isRecord(item.input) && item.input.variant === "KillTask" && item.input.task_id === taskId);
    if (!kill) return false;
    const { item } = await client.request("orchestration.getTurnItem", { threadId, itemId: kill.id });
    if (item?.id !== kill.id || item.type !== "dynamic_tool" || !isRecord(item.output) ||
        item.output.type !== "KillTask" || !isRecord(item.output.Result) ||
        item.output.Result.task_id !== taskId || item.output.Result.outcome !== "killed") return false;
  }
  return true;
}

async function readControlledUpdate(store: Store, client: T3ChatClient, session: ChatProviderSession, retainedMain: boolean) {
  const config = await client.config();
  if (config.environment.environmentId !== session.environmentId)
    throw new Error("The update backend environment changed.");
  const shell = await client.shellSnapshot();
  const ids = new Set([
    session.threadId,
    ...[...shell.threads, ...shell.archivedThreads]
      .filter(thread => thread.activeRunId ||
        ["preparing", "queued", "starting", "running", "waiting"].includes(thread.status) ||
        thread.pendingRuntimeRequest || thread.pendingBackgroundTasks?.length)
      .map(thread => thread.id),
  ]);
  const projections = await Promise.all([...ids].map(async threadId => {
    const projection = await client.request("orchestration.getThreadProjection", { threadId });
    if (projection.thread.id !== threadId)
      throw new Error("The update thread identity changed.");
    return projection;
  }));
  const main = projections[0]!;
  const decision = retainedMain && main.runtimeRequests.find(blockingUpdateDecision);
  if (decision) throw updateDecisionError(main, session.environmentId, decision);
  return { projections, runs: updatePauseRuns(store, projections, config) };
}

async function awaitControlledUpdate(store: Store, client: T3ChatClient, session: ChatProviderSession, retainedMain: boolean) {
  // A running record can arrive before its provider turn, or outlive its final turn event.
  for (const wait of [250, 750]) {
    try {
      return await readControlledUpdate(store, client, session, retainedMain);
    } catch (error) {
      if (!(error instanceof ProviderSessionUpdatePending)) throw error;
    }
    await delay(wait);
  }
  return readControlledUpdate(store, client, session, retainedMain);
}

// Repeated deferrals shouldn't stop intake. The installer still checks every guard after stopping it.
export async function observeProviderSessionUpdateWait(store: Store, environmentId: string) {
  const connection = store.get("connection");
  const session = store.get(`chat-session:${store.get("chat-current-session")}`);
  if (store.get("coordinator-backend") !== "tot-t3" || connection?.owner !== "tot" ||
    connection.environmentId !== environmentId || session?.environmentId !== environmentId)
    return;
  // A supervisor can already be serving host identity while its engine is
  // recovering. Keep intake running until a read succeeds or defer the update.
  for (let attempt = 0; ; attempt++) {
    const client = new T3ChatClient(store);
    try {
      if (client.authorized()) await awaitControlledUpdate(store, client, session, false);
      return;
    } catch (error) {
      if (error instanceof ProviderSessionUpdatePending) return error;
      // Other blockers (including expired authorization) require the authoritative check.
      if (!(error instanceof Error && error.name === "TimeoutError")) return;
      if (attempt >= 2)
        return new HostUpdateBusyError("Waiting for Tot Chat to finish recovering before updating.");
    } finally {
      client.close();
    }
    await delay(500);
  }
}
export function chatGatewayUrl(port = process.env.TOT_PORT ?? 4317) {
  const value = Number(port);
  if (!Number.isInteger(value) || value < 1 || value > 65535)
    throw new Error("TOT_PORT must select a fixed local service port.");
  return `http://127.0.0.1:${value}/chat/mcp`;
}
/** The Tot Chat backend's loopback port. A development instance sets its own TOT_CHAT_PORT. */
export function chatBackendPort(port = process.env.TOT_CHAT_PORT ?? 4319) {
  const value = Number(port);
  if (!Number.isInteger(value) || value < 1 || value > 65535)
    throw new Error("TOT_CHAT_PORT must select a fixed local service port.");
  return value;
}
const sha = (bytes: string | NodeJS.ArrayBufferView<ArrayBufferLike> | NonSharedBuffer) =>
  createHash("sha256").update(bytes).digest("hex");
async function verifyDistribution(
  artifact: { distribution: string; distributionSha256: string } & (
    | { files: RuntimeManifest["files"]; links: RuntimeManifest["links"] }
    | { manifestPath: string }
  ),
) {
  const manifest =
    "files" in artifact
      ? runtimeManifest(artifact)
      : runtimeManifest(parseJson(await readFile(artifact.manifestPath, "utf8")));
  if (!manifest.files || sha(Buffer.from(JSON.stringify(manifest))) !== artifact.distributionSha256)
    throw new Error("The Tot Chat bundle manifest is incomplete.");
  const files = Object.entries(manifest.files);
  if (files.some(([name]) => name.startsWith("/") || name.split("/").includes("..")))
    throw new Error("A pinned Tot Chat runtime file changed.");
  // Sixteen readers bound open files while hashing the package's thousands of pinned files.
  // The first mismatch or read failure stops the remaining readers.
  let stopped = false;
  await Promise.all(
    Array.from({ length: Math.min(16, files.length) }, async () => {
      try {
        while (!stopped && files.length) {
          const entry = files.pop();
          if (!entry) break;
          if (sha(await readFile(join(artifact.distribution, entry[0]))) !== entry[1])
            throw new Error("A pinned Tot Chat runtime file changed.");
        }
      } catch (error) {
        stopped = true;
        throw error;
      }
    }),
  );
  const links = Object.entries(manifest.links ?? {}).map(([name, target]) => ({
    path: join(artifact.distribution, name),
    target,
  }));
  if (
    links.some(
      ({ path, target }) => !resolve(dirname(path), target).startsWith(artifact.distribution + "/"),
    ) ||
    (await Promise.all(links.map(({ path }) => readlink(path)))).some(
      (actual, index) => actual !== links[index]?.target,
    )
  )
    throw new Error("A Tot Chat runtime dependency link left its immutable package.");
}
const quote = (value: string) => {
  if (
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error("Unsupported Tot Chat service path.");
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$")}"`;
};

export class TotChatRuntime {
  store;
  directory;
  root;

  constructor(store: Store, directory: string, root: string) {
    this.store = store;
    this.directory = directory;
    this.root = root;
  }
  async install({
    update = false,
    heldSourceSha256,
    bundledDistribution = false,
  }: { update?: boolean; heldSourceSha256?: string; bundledDistribution?: boolean } = {}) {
    if (
      !(
        (process.platform === "linux" && process.arch === "x64") ||
        (process.platform === "darwin" && ["arm64", "x64"].includes(process.arch))
      )
    )
      throw new Error(
        "Local Tot hosting is supported on Linux x64 and macOS. Other devices can connect to an existing host.",
      );
    // Match Node's resolved module path so symlink aliases cannot rewrite a live launcher.
    this.root = await realpath(this.root);
    const artifact = chatRuntimeArtifact(
      await readFile(join(this.root, "out/tot-chat-artifact.json"), "utf8"),
    );
    const identity =
      artifact.distribution === "runtime/tot-chat" ? sourceIdentity(this.root) : null;
    const packaged =
      identity?.sourceCommit === artifact.sourceCommit && identity?.sourceDirty === false;
    if (bundledDistribution && !packaged)
      throw new Error("Only a verified installed host can use its bundled Tot engine directly.");
    if (artifact.distribution === "runtime/tot-chat" && !packaged)
      throw new Error(
        "The packaged Tot Chat source identity changed. Preserve the current runtime.",
      );
    if (packaged) {
      artifact.distribution = join(this.root, "runtime/tot-chat");
      artifact.entry = join(artifact.distribution, artifact.entryRelative);
      artifact.node = join(this.root, "bin/node");
      artifact.sourceDirectory = this.root;
    }
    if (artifact.platform !== process.platform || artifact.arch !== process.arch)
      throw new Error("The Tot Chat bundle belongs to another platform.");
    if (
      artifact.product !== "Tot Chat" ||
      (artifact.sourceDirty && !heldSourceSha256) ||
      sha(await readFile(artifact.entry)) !== artifact.entrySha256
    )
      throw new Error("Build the exact clean Tot Chat fork before installing its service.");
    await verifyDistribution(artifact);
    const [head, status] = packaged
      ? [{ stdout: artifact.sourceCommit }, { stdout: "" }]
      : await Promise.all([
          exec("git", ["rev-parse", "HEAD"], { cwd: this.root }),
          exec("git", ["status", "--porcelain"], { cwd: this.root }),
        ]);
    const current = head.stdout.trim();
    const changes = status.stdout.trimEnd();
    const held = await verifyHeldBuildSource(
      this.root,
      artifact.heldSource,
      heldSourceSha256,
      changes,
    );
    if ((artifact.sourceDirty || changes) && !held)
      throw new Error(
        "Build the exact clean Tot Chat fork or verify the explicitly fingerprinted held source before installing.",
      );
    if (current !== artifact.sourceCommit)
      throw new Error("The Tot Chat artifact is from another source commit.");
    const saved = this.store.get("chat-t3-runtime");
    const bundledManifest = join(this.root, "out/tot-chat-artifact.json");
    // Fresh packaged setup follows the installer. Keep that same verified engine rather
    // than replacing its live service with a second, private copy of the bundle.
    const reuseInstalledBundle =
      !update &&
      packaged &&
      saved?.phase === "ready" &&
      saved.sourceCommit === artifact.sourceCommit &&
      saved.distributionSha256 === artifact.distributionSha256 &&
      saved.distribution === artifact.distribution &&
      saved.manifestPath === bundledManifest &&
      saved.entry === artifact.entry &&
      saved.entrySha256 === artifact.entrySha256;
    const useBundledDistribution = bundledDistribution || reuseInstalledBundle;
    const updateReceipt = update ? await this.updateBoundary(saved) : null;
    const port = chatBackendPort(),
      endpoint = `http://127.0.0.1:${port}`;
    if (!saved)
      await new Promise((resolve, reject) => {
        const probe = createServer();
        probe.once("error", () =>
          reject(new Error("The Tot Chat port is occupied. No listener was changed.")),
        );
        probe.listen(port, "127.0.0.1", () => probe.close(resolve));
      });
    const owned = join(this.directory, "chat");
    const baseDir = join(owned, "backend-data"),
      workspace = join(owned, "workspace"),
      temporary = join(owned, "tmp");
    await Promise.all(
      [workspace, temporary].map((path) => mkdir(path, { recursive: true, mode: 0o700 })),
    );
    const instructionsFile = join(owned, "instructions.txt"),
      secretFile = join(owned, "gateway.key");
    let key;
    try {
      key = (await readFile(secretFile, "utf8")).trim();
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
    if (!key) {
      key = randomBytes(32).toString("base64url");
      await writeFile(secretFile, key + "\n", { flag: "wx", mode: 0o600 });
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(key))
      throw new Error("The existing Tot Chat gateway key was preserved but is invalid.");
    new HapstackUpdates(this.store, this.directory);
    const policy = providerInstructions(this.store);
    await writeSessionInstructions({ instructionsFile, workspace }, policy);
    // The host installer already retained the whole versioned bundle outside the app.
    // Start its engine directly instead of copying all dependencies into private state again.
    const installedDistribution = useBundledDistribution
      ? artifact.distribution
      : join(owned, "runtimes", artifact.distributionSha256);
    const manifestPath = useBundledDistribution
      ? bundledManifest
      : join(installedDistribution, "runtime-files.json");
    let installed = useBundledDistribution;
    try {
      await readFile(manifestPath);
      installed = true;
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
    if (!installed) {
      await mkdir(join(owned, "runtimes"), { recursive: true, mode: 0o700 });
      const staging = `${installedDistribution}.staging-${Date.now()}`;
      await cp(artifact.distribution, staging, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        force: false,
        errorOnExist: true,
      });
      await writeFile(
        join(staging, "runtime-files.json"),
        JSON.stringify({ files: artifact.files, links: artifact.links }),
        { mode: 0o600, flag: "wx" },
      );
      await rename(staging, installedDistribution);
    }
    const entry = join(installedDistribution, artifact.entryRelative);
    if (!useBundledDistribution)
      await verifyDistribution({ ...artifact, distribution: installedDistribution });
    const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const browserRuntime = await snapshotChatBridge(
      fileURLToPath(new URL("../", import.meta.url)),
      owned,
    );
    const launcher = `#!/bin/sh\nexec ${shellQuote(artifact.node)} ${shellQuote(browserRuntime)} ${shellQuote(entry)} "$@"\n`;
    const executable = await snapshotChatLauncher(owned, launcher);
    const unitPath = serviceFile(unit);
    const directory = dirname(unitPath);
    await mkdir(directory, { recursive: true });
    let previous;
    try {
      previous = await readFile(unitPath, "utf8");
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
    const providerSource = this.store.get("chat-provider-source");
    const args = [
      executable,
      "serve",
      "--base-dir",
      baseDir,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ];
    const hostPath = process.env.PATH ?? "/usr/bin:/bin";
    const supervisedEnvironment = {
      HOME: homedir(),
      PATH: packaged ? join(this.root, "bin/blood") + delimiter + hostPath : hostPath,
      ...(packaged ? { TOT_BUNDLED_BLOOD: "1" } : {}),
      TMPDIR: temporary,
      TOT_CHAT_INSTRUCTIONS_FILE: instructionsFile,
      TOT_CHAT_GATEWAY_URL: chatGatewayUrl(),
      TOT_CHAT_GATEWAY_SECRET_FILE: secretFile,
      ...(providerSource?.local === true &&
      providerSource.environmentId === this.store.get("connection")?.environmentId &&
      providerSource.credentialsDirectory
        ? { TOT_CHAT_PROVIDER_CREDENTIALS_DIR: providerSource.credentialsDirectory }
        : {}),
    };
    const text = supervisorDirectory()
      ? supervisorSpecText({
          args,
          cwd: workspace,
          environment: supervisedEnvironment,
          restart: "on-failure",
          restartSec: 3,
        })
      : process.platform === "darwin"
        ? launchAgent({
            unit,
            args,
            cwd: workspace,
            log: join(owned, "backend.log"),
            environment: supervisedEnvironment,
          })
        : [
            marker,
            "[Unit]",
            "Description=Tot Chat backend",
            "",
            "[Service]",
            "Type=simple",
            `WorkingDirectory=${workspace.replaceAll("%", "%%")}`,
            ...Object.entries(supervisedEnvironment).map(
              ([key, value]) => `Environment=${quote(`${key}=${value}`)}`,
            ),
            `ExecStart=${args.map(quote).join(" ")}`,
            "Restart=on-failure",
            "RestartSec=3",
            "UMask=0077",
            "",
          ].join("\n");
    if (previous && previous !== text) {
      if (
        !saved ||
        sha(Buffer.from(previous)) !== saved.unitSha256 ||
        (this.store.get("coordinator-backend") === "tot-t3" && !updateReceipt)
      )
        throw new Error(
          "The existing Tot Chat service differs. Preserve it and update only at an acknowledged idle boundary.",
        );
      const handoff = this.store.get("chat-handoff");
      if (handoff && !updateReceipt) {
        if (
          ![
            "creating",
            "creation-uncertain",
            "prepared",
            "acknowledged",
            "activation-blocked",
            "cancelled",
          ].includes(handoff.phase)
        )
          throw new Error("The installed Tot Chat backend has an active ownership epoch.");
        const client = new T3ChatClient(this.store);
        try {
          const projection = await client.request("orchestration.getThreadProjection", {
            threadId: handoff.to.threadId,
          });
          if (
            projection.thread.id !== handoff.to.threadId ||
            projection.runs.some(
              (run: { status: string }) =>
                !["completed", "failed", "interrupted", "cancelled"].includes(run.status),
            ) ||
            projection.runtimeRequests.some(
              (request: { status: string }) => request.status === "pending",
            )
          )
            throw new Error("The prepared target has live work or pending decisions.");
        } finally {
          client.close();
        }
      }
      await serviceStop(unit);
      await writeFile(`${unitPath}.backup`, previous, { mode: 0o600 });
      await writeFile(unitPath, text, { mode: 0o600 });
      await serviceReload();
    }
    if (!previous) {
      await writeFile(unitPath, text, { mode: 0o600, flag: "wx" });
      await serviceReload();
    }
    const { files: _files, links: _links, ...metadata } = artifact;
    const keepReady =
      reuseInstalledBundle &&
      previous === text &&
      saved.unitPath === unitPath &&
      saved.unitSha256 === sha(Buffer.from(text)) &&
      saved.executable === executable &&
      saved.executableSha256 === sha(Buffer.from(launcher)) &&
      saved.endpoint === endpoint &&
      Boolean(saved.environmentId);
    this.store.set("chat-t3-runtime", {
      ...saved,
      ...metadata,
      files: undefined,
      links: undefined,
      entry,
      distribution: installedDistribution,
      manifestPath,
      endpoint,
      unit,
      unitPath,
      unitSha256: sha(Buffer.from(text)),
      executable,
      executableSha256: sha(Buffer.from(launcher)),
      baseDir,
      workspace,
      instructionsFile,
      secretFile,
      instructionHash: policy.hash,
      instructionVersion: policy.version,
      phase: keepReady ? "ready" : "installed",
    });
    if (updateReceipt)
      this.store.set(`chat-runtime-update:${artifact.sourceCommit}`, {
        ...updateReceipt,
        toCommit: artifact.sourceCommit,
        installedAt: new Date().toISOString(),
      });
    await serviceStart(unit);
    // Large conversation stores can still be recovering when the socket opens.
    // Probe promptly on small installs, with a bounded wall-clock budget for slow ones.
    const readyBy = Date.now() + 120_000;
    while (Date.now() < readyBy) {
      try {
        const response = await fetch(endpoint + "/.well-known/t3/environment", {
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(1, Math.min(3000, readyBy - Date.now()))),
        });
        const descriptor: unknown = response.ok && (await response.json());
        if (
          isRecord(descriptor) &&
          typeof descriptor.environmentId === "string" &&
          descriptor.environmentId &&
          descriptor.orchestrationProtocolVersion === 2
        ) {
          if (
            (saved?.environmentId && saved.environmentId !== descriptor.environmentId) ||
            (descriptor.environmentId === this.store.get("connection")?.environmentId &&
              this.store.get("connection")?.owner !== "tot")
          )
            throw new Error(
              "The Tot Chat environment identity changed or matches the project backend.",
            );
          const runtime = {
            ...this.store.get("chat-t3-runtime"),
            environmentId: descriptor.environmentId,
            phase: "ready",
          };
          this.store.set("chat-t3-runtime", runtime);
          return {
            product: "Tot Chat",
            sourceCommit: artifact.sourceCommit,
            upstreamCommit: artifact.upstreamCommit,
            environmentId: runtime.environmentId,
            endpoint,
            unit,
          };
        }
      } catch (error) {
        if (errorMessage(error).includes("environment identity")) throw error;
      }
      await delay(Math.max(0, Math.min(100, readyBy - Date.now())));
    }
    throw new Error(
      "Tot Chat was installed but its environment descriptor is not ready. No coordinator cutover occurred.",
    );
  }
  async updateBoundary(saved: ChatRuntimeRecord | null, { pauseActive = false, forQuit = false } = {}) {
    const service = await serviceStatus("tot-local.service");
    // Intake can also exit 130 on a requested stop; accept only that exact interrupted state.
    const intakeStopped =
      service === "inactive" || (await serviceStoppedAfterInterrupt("tot-local.service"));
    if ((!intakeStopped && !forQuit) || !saved || this.store.get("coordinator-backend") !== "tot-t3")
      throw new Error(
        "An owned Tot Chat update requires Tot intake to be stopped at an idle boundary.",
      );
    const session = this.store.get(`chat-session:${this.store.get("chat-current-session")}`);
    if (!session || session.environmentId !== saved.environmentId)
      throw new Error("The exact Tot Chat source could not be verified for this update.");
    const paused = this.store.get("chat-update-pause");
    if (
      !forQuit && paused?.phase === "paused" &&
      paused.fromCommit === saved.sourceCommit &&
      paused.environmentId === saved.environmentId &&
      paused.sessionId === session.id &&
      paused.threadId === session.threadId &&
      paused.epoch === session.epoch &&
      ((await serviceStatus(unit)) === "inactive" || (await serviceStoppedAfterInterrupt(unit)))
    )
      return paused;
    const owned = this.store.get("connection");
    const checksOwned =
      (pauseActive || forQuit) && owned?.owner === "tot" && owned.environmentId === saved.environmentId;
    const controlled = !forQuit && checksOwned;
    if (!controlled && (session.activeInputId || session.activeRunId))
      throw new HostUpdateBusyError("Waiting for Tot to finish its current turn.");
    const inputs = this.store.db
      .prepare("SELECT key, value FROM settings WHERE key GLOB 'provider-input:*'")
      .all()
      .map((row) => ({ key: row.key, input: JSON.parse(String(row.value)) as InputReceipt | null }));
    const retained: InputReceipt[] = [];
    for (const { key, input } of inputs) {
      if (!input || !["preparing", "dispatching", "uncertain"].includes(input.phase)) continue;
      const owner = input.sessionId === session.id
        ? session
        : checksOwned ? this.store.get(`chat-session:${input.sessionId}`) : null;
      if (!owner || owner.environmentId !== saved.environmentId) continue;
      if (
        (!controlled && input.recovery !== "observe-only") ||
        key !== `provider-input:${input.id}` ||
        !canRetainUpdateInput(this.store, owner, input)
      )
        throw new HostUpdateBusyError("Waiting for Tot to confirm delivery of its current input.");
      retained.push(input);
    }
    const client = new T3ChatClient(this.store);
    try {
      // An upgrade can require new scopes. Renew through the owned CLI before the
      // authoritative idle check, while preserving the existing environment identity.
      if (!forQuit) await client.provisionAuthorization();
      if (controlled) {
        const retainedMain = retained.some((input) => input.sessionId === session.id);
        const { projections, runs } = await awaitControlledUpdate(this.store, client, session, retainedMain);
        const receipt = {
          phase: "prepared" as const,
          fromCommit: saved.sourceCommit,
          sessionId: session.id,
          environmentId: session.environmentId,
          threadId: session.threadId,
          epoch: session.epoch,
          cursor: this.store.get(`chat-cursor:${session.id}`, 0),
          retainedMessageQuestions: projections.flatMap((projection) =>
            projection.runtimeRequests
              .filter((request) => request.status === "pending")
              .map((request) => request.id),
          ),
          observedAt: new Date().toISOString(),
          runs,
        };
        this.store.transaction(() => {
          // A read-only projection can confirm arrival, but absence is not permission to send.
          for (const input of retained) {
            this.store.set(`provider-input:${input.id}`, {
              ...input,
              phase: "uncertain",
              recovery: "observe-only",
            });
            if (input.kind !== "user" || this.store.get(`stop:${input.workId}`)) continue;
            const work = this.store.all("work", "id=?", input.workId)[0];
            if (work && ["sending", "recovering"].includes(work.status))
              this.store.put("work", { ...work, status: "recovering", error: updateSendUnconfirmed });
          }
          if (retainedMain)
            this.store.set(`chat-session:${session.id}`, { ...session, state: "unverified" });
          this.store.set("chat-update-pause", receipt);
        });
        // Native shutdown records idempotent restart effects before releasing provider sessions.
        await serviceStop(unit);
        if (
          (await serviceStatus(unit)) !== "inactive" &&
          !(await serviceStoppedAfterInterrupt(unit))
        )
          throw new Error("The backend did not confirm its update pause.");
        const confirmed = { ...receipt, phase: "paused" as const };
        this.store.set("chat-update-pause", confirmed);
        return confirmed;
      }
      const projection = await client.request("orchestration.getThreadProjection", {
        threadId: session.threadId,
      });
      const terminal = (value: string) =>
        ["completed", "failed", "interrupted", "cancelled"].includes(value);
      const blocking = projection.runtimeRequests.filter(
        (request: { status: string; kind: string; responseCapability: { type: string } }) =>
          request.status === "pending" &&
          !(request.kind === "user_input" && request.responseCapability.type === "message"),
      );
      if (projection.thread.id !== session.threadId)
        throw new Error("The exact Tot Chat thread could not be verified for this update.");
      if (this.store.get("connection")?.owner === "tot") {
        const shell = await client.shellSnapshot();
        for (const thread of [...shell.threads, ...shell.archivedThreads]) {
          if (thread.activeRunId ||
            ["preparing", "queued", "starting", "running", "waiting"].includes(thread.status) ||
            (thread.pendingRuntimeRequest && (thread.pendingRuntimeRequest.kind !== "user_input" ||
              (forQuit && thread.id !== session.threadId))) ||
            (thread.pendingBackgroundTasks?.length &&
              !(thread.status === "completed" && !forQuit &&
                await confirmedGrokStops(client, thread.id, thread.pendingBackgroundTasks))))
            throw new HostUpdateBusyError(
              "Waiting for Tot's project and background threads to finish.",
            );
        }
      }
      if (
        projection.runs.some((run) => !terminal(run.status)) ||
        projection.subagents.some((child) => !terminal(child.status)) ||
        blocking.length
      )
        throw new HostUpdateBusyError(
          "Waiting for Tot's active work or provider decision to finish.",
        );
      for (const work of this.store.all("work")) {
        if (
          this.store.get(`work-source:${work.id}`)?.sessionId === session.id &&
          this.store.get(`stop:${work.id}`)?.completed === false
        )
          throw new HostUpdateBusyError("Waiting for Tot to confirm its current stop request.");
      }
      return {
        fromCommit: saved.sourceCommit,
        sessionId: session.id,
        environmentId: session.environmentId,
        threadId: session.threadId,
        epoch: session.epoch,
        cursor: this.store.get(`chat-cursor:${session.id}`, 0),
        retainedMessageQuestions: projection.runtimeRequests
          .filter((request: { status: string }) => request.status === "pending")
          .map((request) => request.id),
        observedAt: new Date().toISOString(),
      };
    } finally {
      client.close();
    }
  }
  async start(signal?: AbortSignal) {
    const runtime = this.store.get("chat-t3-runtime");
    if (!runtime) return;
    await verifyDistribution(runtime);
    if (
      runtime.unitPath !== serviceFile(unit) ||
      sha(await readFile(runtime.unitPath)) !== runtime.unitSha256 ||
      sha(await readFile(runtime.entry)) !== runtime.entrySha256 ||
      sha(await readFile(runtime.executable)) !== runtime.executableSha256
    )
      throw new Error(
        "Tot Chat’s installed service identity changed. It was preserved without starting another runtime.",
      );
    signal?.throwIfAborted();
    await serviceStart(unit);
    if (runtime.phase === "ready") await waitForChatEngine(runtime, signal);
  }
}

async function waitForChatEngine(runtime: ChatRuntimeRecord, signal?: AbortSignal) {
  const origin = new URL(runtime.endpoint);
  if (
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    origin.origin !== runtime.endpoint ||
    !runtime.environmentId
  )
    throw new Error("The installed Tot Chat backend does not have a verified loopback identity.");
  const descriptor = new URL("/.well-known/t3/environment", origin);
  // A supervisor acknowledges spawn, not readiness. It owns process restarts;
  // intake waits independently so a slow engine doesn't block host identity or the window.
  for (let retry = 100; ; retry = Math.min(retry * 2, 1000)) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(2000);
    const attempt = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetch(descriptor, { redirect: "manual", signal: attempt }).catch(
      () => null,
    );
    if (response?.ok) {
      const data: unknown = await response.json().catch(() => null);
      signal?.throwIfAborted();
      if (
        isRecord(data) &&
        data.environmentId === runtime.environmentId &&
        data.orchestrationProtocolVersion === 2
      )
        return;
      if (!timeout.aborted) throw new Error("The dedicated Tot chat environment identity changed.");
    } else if (response) {
      await response.body?.cancel().catch(() => {});
      if (![502, 503, 504].includes(response.status))
        throw new Error(`Tot Chat's readiness check was refused (HTTP ${response.status}).`);
    }
    await delay(retry, undefined, { signal });
  }
}
