import {
  readFile,
  writeFile,
  mkdir,
  cp,
  rename,
  lstat,
  readlink,
  rm,
  readdir,
} from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { snapshotDatabase } from "../src/sqlite-snapshot.ts";
import { stableMigrationBlocker } from "../src/host-update-compatibility.ts";
import { Store } from "../src/store.ts";
import { observeProviderSessionUpdateWait, TotChatRuntime } from "../src/chat/runtime.ts";
import { ProviderSessionUpdatePending } from "../src/chat/update-pause.ts";
import { retainUpdateHold, releaseUpdateHold } from "../src/chat/update-hold.ts";
import { recordHostUpdateDecision } from "../src/chat/update-decision.ts";
import type { HostAppUpdateState } from "../src/host-app-update.ts";
import {
  HostUpdateBusyError,
  type HostInstallResult,
  type HostInstallStage,
} from "../src/shared/host-update.ts";
import { newerVersion } from "../src/desktop-releases.ts";
import { sourceIdentity } from "../src/source-identity.ts";
import { prepareDesktopService } from "./desktop-service.ts";
import {
  serviceFile,
  serviceStart,
  serviceStop,
  serviceReload,
  serviceStatus,
  launchAgent,
  supervisorDirectory,
  supervisorSpecText,
} from "../src/host-service.ts";
import { fileURLToPath } from "node:url";
import { appHostOwner } from "../src/app-host-session.ts";

const exec = promisify(execFile);
export const closedHostPort = (error: unknown) =>
  error instanceof TypeError &&
  typeof error.cause === "object" &&
  error.cause !== null &&
  "code" in error.cause &&
  error.cause.code === "ECONNREFUSED";
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const optional = async (path: string) => {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
};
export const quoteHostValue = (value: string, argument = false) => {
  if (
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error("Service configuration contains an unsupported control character.");
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", () => (argument ? "$$" : "$"))}"`;
};

export function sameHostIdentity(
  previous: {
    instanceId: string;
    chatEnvironmentId: string | null;
    workerEnvironmentId: string | null;
  },
  state: Record<string, unknown>,
) {
  if (
    state.instanceId !== previous.instanceId ||
    state.chatEnvironmentId !== previous.chatEnvironmentId
  )
    return false;
  if (state.workerEnvironmentId === previous.workerEnvironmentId) return true;
  // Only the recorded external-to-owned transition may change a worker environment.
  return (
    state.projectExecution === "tot" &&
    typeof state.chatEnvironmentId === "string" &&
    state.workerEnvironmentId === state.chatEnvironmentId &&
    state.previousWorkerEnvironmentId === previous.workerEnvironmentId
  );
}

/** Explicit host-role setup. Program versions and private state always have different locations. */
export async function installHost(
  bundle = resolve(import.meta.dirname, ".."),
  progress: (stage: HostInstallStage) => void = () => {},
  stableReturn = false,
): Promise<
  HostInstallResult & {
    reusedState?: boolean;
    instanceId?: string;
  }
> {
  if (!((process.platform === "linux" && process.arch === "x64") || process.platform === "darwin"))
    throw new Error("This release supports Linux x64 and Mac hosting.");
  const metadata = JSON.parse(await readFile(join(bundle, "tot-host-release.json"), "utf8"));
  if (
    !/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(metadata.version) ||
    !/^[a-f0-9]{40}$/.test(metadata.sourceCommit)
  )
    throw new Error("Invalid host release identity.");
  const identity = sourceIdentity(bundle);
  if (
    identity.sourceCommit !== metadata.sourceCommit ||
    identity.sourceDirty !== false ||
    metadata.platform !== process.platform ||
    metadata.arch !== process.arch
  )
    throw new Error("The bundled host does not match its release identity.");
  progress("preparing");
  const home = homedir();
  const base =
    process.platform === "darwin"
      ? join(home, "Library/Application Support/tot-host")
      : join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "tot-host");
  await mkdir(base, { recursive: true, mode: 0o700 });
  const receiptPath = join(base, "installation.json");
  const receiptText = await optional(receiptPath);
  const receipt = receiptText ? JSON.parse(receiptText) : null;
  const unitPath = serviceFile("tot-local.service");
  const originalUnit = await optional(unitPath);
  // The first install under the app's supervisor moves the host off its systemd or launchd unit.
  const supervised = supervisorDirectory() !== null;
  const legacyUnitPath = serviceFile("tot-local.service", process.platform, home, null);
  const legacyNativeUnitPath = serviceFile("tot-chat.service", process.platform, home, null);
  const legacyUnit = supervised && !originalUnit ? await optional(legacyUnitPath) : null;
  const legacy = legacyUnit ? null : undefined;
  const currentState = await serviceStatus("tot-local.service", legacy);
  if (stableReturn && (!receipt || !originalUnit || hash(originalUnit) !== receipt.unitSha256 ||
    (receipt.sourceCommit !== metadata.sourceCommit && !newerVersion(metadata.version, receipt.version))))
    throw new Error("The local host changed during the Stable switch. Its data was preserved.");
  // A same-source channel switch still relaunches the supervising desktop, so it needs
  // the normal update boundary. Host setup can reuse that source without restarting.
  if (
    !stableReturn && receipt &&
    (receipt.sourceCommit === metadata.sourceCommit ||
      newerVersion(receipt.version, metadata.version)) &&
    originalUnit &&
    hash(originalUnit) === receipt.unitSha256
  ) {
    const installed = sourceIdentity(receipt.root);
    if (installed.sourceCommit !== receipt.sourceCommit || installed.sourceDirty !== false)
      throw new Error("The installed host program files changed. The existing state is preserved.");
    await releaseUpdateHold(join(receipt.dataDir, "chat/backend-data"), metadata);
    await serviceStart("tot-local.service");
    return { origin: receipt.origin as string, version: receipt.version, reusedState: true };
  }
  let dataDir =
    receipt?.dataDir ??
    (process.platform === "darwin"
      ? join(base, "state")
      : join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "tot"));
  let envText = "";
  let servicePath = process.env.PATH ?? "/usr/bin:/bin";
  let preservedEnvironment: Record<string, string> = receipt?.environment ?? {};
  let previousInstance: {
    instanceId: string;
    chatEnvironmentId: string | null;
    workerEnvironmentId: string | null;
  } | null = null;
  let port = receipt?.port ?? 4317;
  if (legacyUnit && receipt) {
    if (hash(legacyUnit) !== receipt.unitSha256)
      throw new Error("The installed host service was customized. It has been preserved.");
    envText = (await optional(join(base, "host.env"))) ?? "";
    servicePath = receipt.servicePath;
  } else if (originalUnit) {
    if (receipt) {
      if (hash(originalUnit) !== receipt.unitSha256)
        throw new Error("The installed host service was customized. It has been preserved.");
      envText = (await optional(join(base, "host.env"))) ?? "";
      servicePath = receipt.servicePath;
    } else if (
      process.platform === "linux" &&
      originalUnit.startsWith("# Tot managed user service v1\n")
    ) {
      // Adoption is allowed only after the existing managed installer verifies the exact unit.
      const shown = (
        await exec(
          "systemctl",
          ["--user", "show", "tot-local.service", "-p", "WorkingDirectory,MainPID"],
          { timeout: 10000 },
        )
      ).stdout;
      const fields = Object.fromEntries(
        shown
          .trim()
          .split("\n")
          .map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)];
          }),
      );
      if (!/^[1-9]\d*$/.test(fields.MainPID))
        throw new Error("Start the existing Tot service before adopting its state.");
      const environment = Object.fromEntries(
        (await readFile(`/proc/${fields.MainPID}/environ`, "utf8"))
          .split("\0")
          .filter(Boolean)
          .map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)];
          }),
      );
      const existing = await prepareDesktopService({
        root: fields.WorkingDirectory,
        home,
        node: await readlink(`/proc/${fields.MainPID}/exe`),
        environment,
      });
      dataDir = existing.dataDir;
      envText = (await optional(existing.envFile)) ?? "";
      servicePath = environment.PATH ?? servicePath;
      port = Number(new URL(existing.origin).port);
      preservedEnvironment = Object.fromEntries(
        [
          "TOT_PUBLIC_ORIGIN",
          "TOT_ALLOWED_ORIGINS",
          "TOT_T3_PUBLIC_ENDPOINT",
          "TOT_APNS_CREDENTIALS_FILE",
          "TOT_APNS_TOPIC",
          "TOT_APNS_ENVIRONMENT",
          "TOT_PUSH_ENABLED",
          "TOT_PUSH_SUBJECT",
          "TOT_PUSH_PUBLIC_KEY",
          "TOT_PUSH_PRIVATE_KEY",
          "NODE_ENV",
          "NODE_OPTIONS",
          "XDG_CONFIG_HOME",
          "XDG_DATA_HOME",
        ]
          .filter((key) => environment[key] !== undefined)
          .map((key) => [key, environment[key]]),
      );
    } else throw new Error("An unrelated Tot host service exists. It has been preserved.");
  } else if (receipt || currentState === "active")
    throw new Error(
      "The existing host service identity could not be verified. It has been preserved.",
    );
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || !resolve(dataDir).startsWith("/"))
    throw new Error("Invalid existing host configuration.");
  dataDir = resolve(dataDir);
  const origin = `http://127.0.0.1:${port}`;
  const deferred = (reason: string): HostInstallResult => ({
    origin,
    version: receipt?.version ?? "unknown",
    deferred: { version: metadata.version, reason },
  });
  const providerSessionWait = (error: ProviderSessionUpdatePending): HostInstallResult => {
    console.warn(`Update waiting on thread ${error.threadId}, run ${error.runId}.`);
    return {
      origin,
      version: receipt?.version ?? "unknown",
      deferred: { version: metadata.version, reason: error.message, retry: "provider-session" },
    };
  };
  if (currentState === "active") {
    const response = await fetch(`${origin}/api/machines?identity=1`, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("The current host could not confirm its existing state.");
    const state = await response.json();
    previousInstance = {
      instanceId: state.instanceId,
      chatEnvironmentId: state.chatEnvironmentId,
      workerEnvironmentId: state.workerEnvironmentId,
    };
    // Keep intake alive while native work finishes, so it can persist the terminal state.
    // updateBoundary below repeats the authoritative checks after intake stops, closing the race
    // with a new message arriving during preparation.
    if (previousInstance.chatEnvironmentId) {
      let status = await fetch(`${origin}/api/host-update-boundary`, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      // Older installed hosts expose this identity/session through their native state view.
      // Only a missing route permits fallback; authorization and server errors remain failures.
      if (status.status === 404) {
        await status.body?.cancel();
        status = await fetch(`${origin}/api/state?messages=1&native=1`, {
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
      }
      if (!status.ok)
        throw new Error("The current host could not confirm its chat update boundary.");
      const view = await status.json();
      const session = view.coordinator?.session;
      if (
        view.instanceId !== previousInstance.instanceId ||
        view.coordinator?.backend !== "tot-t3" ||
        !session ||
        session.environmentId !== previousInstance.chatEnvironmentId
      )
        throw new Error("The current Tot Chat identity could not be verified for this update.");
      if (
        (session.activeInputId || session.activeRunId || session.state !== "idle") &&
        state.projectExecution !== "tot"
      )
        return deferred("Waiting for Tot to finish its current turn.");
      if (state.projectExecution === "tot") {
        const live = new Store(dataDir, { readOnly: true });
        try {
          const wait = await observeProviderSessionUpdateWait(live, session.environmentId);
          if (wait instanceof ProviderSessionUpdatePending) return providerSessionWait(wait);
          if (wait) return deferred(wait.message);
        } finally {
          live.close();
        }
      }
    }
  } else {
    if (receipt?.instanceId)
      previousInstance = {
        instanceId: receipt.instanceId,
        chatEnvironmentId: receipt.chatEnvironmentId ?? null,
        workerEnvironmentId: receipt.workerEnvironmentId ?? null,
      };
    // An occupied listener must never be mistaken for a fresh host.
    try {
      const response = await fetch(`${origin}/api/machines?identity=1`, {
        signal: AbortSignal.timeout(1000),
        redirect: "error",
      });
      await response.body?.cancel();
      throw new Error("The local Tot port is already occupied. Choose the existing host instead.");
    } catch (error) {
      if (!closedHostPort(error)) throw error;
    }
  }
  const destination = join(
    base,
    "releases",
    `${metadata.version}-${metadata.sourceCommit.slice(0, 12)}`,
  );
  await mkdir(dirname(destination), { recursive: true });
  if (!(await optional(join(destination, "tot-host-release.json")))) {
    try {
      await lstat(destination);
      throw new Error("An incomplete host installation has been preserved.");
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT")
        throw error;
    }
    const staged = `${destination}.next-${process.pid}`;
    try {
      await cp(bundle, staged, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
      });
      await rename(staged, destination);
    } catch (error) {
      await rm(staged, { recursive: true, force: true });
      throw error;
    }
  }
  const installedIdentity = sourceIdentity(destination);
  if (
    installedIdentity.sourceCommit !== metadata.sourceCommit ||
    installedIdentity.sourceDirty !== false
  )
    throw new Error("The installed host source failed its release check.");
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const config = join(base, "host.env");
  const configBefore = await optional(config);
  const suffix = `${metadata.version}-${Date.now()}`;
  const backups = join(base, "backups", suffix);
  await mkdir(backups, { recursive: true, mode: 0o700 });
  if (originalUnit ?? legacyUnit)
    await writeFile(join(backups, "host-service"), (originalUnit ?? legacyUnit)!, {
      mode: 0o600,
      flag: "wx",
    });
  if (configBefore)
    await writeFile(join(backups, "host.env"), configBefore, { mode: 0o600, flag: "wx" });
  const node = join(destination, "bin/node");
  const args = [node, `--env-file-if-exists=${config}`, join(destination, "src/server.ts")];
  const environment = {
    ...preservedEnvironment,
    HOME: home,
    PATH: servicePath,
    TOT_DATA_DIR: dataDir,
    TOT_PORT: String(port),
    TOT_HOST_RELEASE: "1",
    ...(supervised ? { TOT_SUPERVISOR: supervisorDirectory()! } : {}),
    ...Object.fromEntries(
      ["XDG_CONFIG_HOME", "XDG_DATA_HOME"]
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]!]),
    ),
  };
  const text = supervised
    ? supervisorSpecText({
        args,
        cwd: destination,
        environment,
        restart: "on-failure",
        restartSec: 2,
      })
    : process.platform === "darwin"
      ? launchAgent({
          unit: "tot-local.service",
          args,
          cwd: destination,
          environment,
          log: join(base, "host.log"),
        })
      : `# Tot released host service v1\n[Unit]\nDescription=Tot released host\n\n[Service]\nType=simple\nWorkingDirectory=${destination.replaceAll("%", "%%")}\n${Object.entries(
          environment,
        )
          .map(([key, value]) => `Environment=${quoteHostValue(`${key}=${value}`)}`)
          .join(
            "\n",
          )}\nExecStart=${args.map((arg) => quoteHostValue(arg, true)).join(" ")}\nRestart=on-failure\nRestartSec=2\nUMask=0077\n`;
  let store: Store | null = null;
  let updateAttempt: HostAppUpdateState["request"];
  let switched = false;
  let runtimeAttempted = false;
  let heldBackend: string | null = null;
  const nativeUnitPath = serviceFile("tot-chat.service");
  const nativeUnitBefore = await optional(nativeUnitPath);
  const legacyNativeUnit = legacyUnit ? await optional(legacyNativeUnitPath) : null;
  const nativeStateBefore = await serviceStatus("tot-chat.service", legacy);
  const snapshots: { path: string; backup: string | null }[] = [];
  const privateFiles: { path: string; text: string | null }[] = [];
  const snapshot = async (path: string, name: string, stopped = true) => {
    const copy = join(backups, name);
    try {
      await lstat(path);
      await snapshotDatabase(path, copy, stopped);
      if (!snapshots.some((item) => item.path === path)) snapshots.push({ path, backup: copy });
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT")
        throw error;
      snapshots.push({ path, backup: null });
    }
  };
  try {
    if ((await optional(unitPath)) !== originalUnit)
      throw new Error("The host service changed during preparation.");
    progress("stopping");
    if (originalUnit || legacyUnit || currentState === "active" || process.platform === "darwin")
      await serviceStop("tot-local.service", legacy);
    await snapshot(join(dataDir, "tot.sqlite"), "tot.sqlite");
    store = new Store(dataDir);
    updateAttempt = store.get("host-app-update")?.request;
    const runtime = new TotChatRuntime(store, dataDir, destination);
    const currentRuntime = store.get("chat-t3-runtime");
    if (currentRuntime && store.get("connection")?.owner === "tot") {
      heldBackend = currentRuntime.baseDir;
      await retainUpdateHold(heldBackend, metadata);
    }
    if (store.get("chat-t3-runtime") && store.get("coordinator-backend") === "tot-t3")
      await (legacyUnit
        ? withoutSupervisor(() =>
            runtime.updateBoundary(store!.get("chat-t3-runtime"), { pauseActive: true }),
          )
        : runtime.updateBoundary(store.get("chat-t3-runtime"), { pauseActive: true }));
    // The paused legacy engine must not hold its port when the supervised one starts.
    if (legacyUnit) await serviceStop("tot-chat.service", null);
    await snapshot(join(dataDir, "tot.sqlite"), "tot.sqlite");
    const savedRuntime = store.get("chat-t3-runtime");
    const backendData = savedRuntime?.baseDir ?? join(dataDir, "chat/backend-data");
    await snapshot(
      join(backendData, "userdata/statev2.sqlite"),
      "native-state.sqlite",
      (await serviceStatus("tot-chat.service", legacy)) === "inactive",
    );
    if (stableReturn) {
      const reason = stableMigrationBlocker(
        join(destination, "src/tot-chat-migrations.json"), join(backups, "native-state.sqlite"),
      );
      if (reason) throw new Error(reason);
    }
    // server-owner.sqlite is T3's data-less ownership lock, held exclusively by the live native
    // server. It must never be copied, restored or unlinked.
    for (const path of [
      join(dataDir, "chat/instructions.txt"),
      ...(savedRuntime?.executable ? [savedRuntime.executable] : []),
    ])
      privateFiles.push({ path, text: await optional(path) });
    if (nativeUnitBefore)
      await writeFile(join(backups, "native-service"), nativeUnitBefore, { mode: 0o600 });
    await writeFile(config, envText, { mode: 0o600 });
    // Existing conversation and provider settings are retained by the guarded native installer.
    runtimeAttempted = true;
    progress("backend");
    await runtime.install({
      update: store.get("coordinator-backend") === "tot-t3",
      bundledDistribution: true,
    });
    const installedRuntime = store.get("chat-t3-runtime");
    store.db.close();
    store = null;
    await mkdir(dirname(unitPath), { recursive: true });
    if ((await optional(unitPath)) !== originalUnit)
      throw new Error("The host service changed before activation.");
    await writeFile(`${unitPath}.next-${process.pid}`, text, { mode: 0o600, flag: "wx" });
    await rename(`${unitPath}.next-${process.pid}`, unitPath);
    switched = true;
    await serviceReload();
    // A reconnecting older client may have started the previous unit during preparation.
    // Stop it after reloading the replacement so any competing start uses the new program.
    await serviceStop("tot-local.service");
    progress("host");
    await serviceStart("tot-local.service");
    let state: Record<string, unknown> | null = null;
    const readinessDeadline = Date.now() + 60000;
    while (Date.now() < readinessDeadline) {
      try {
        // Identity skips the device list and Tailscale. A full /api/machines read can wait on both.
        // Allow the response to finish without extending the overall startup deadline.
        const response = await fetch(`${origin}/api/machines?identity=1`, {
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(1, Math.min(15000, readinessDeadline - Date.now()))),
        });
        if (response.ok) {
          state = await response.json();
          break;
        }
      } catch {}
      const remaining = readinessDeadline - Date.now();
      if (remaining > 0)
        await new Promise((resolve) => setTimeout(resolve, Math.min(500, remaining)));
    }
    // A host that never answers (a stalled start) is a different failure from a wrong identity.
    if (!state)
      throw new Error(
        "The released host started but did not answer within a minute. The previous host is being restored.",
      );
    if (
      !state.host ||
      typeof state.host !== "object" ||
      !("version" in state.host) ||
      state.host.version !== metadata.version ||
      !("sourceCommit" in state.host) ||
      state.host.sourceCommit !== metadata.sourceCommit ||
      (previousInstance && !sameHostIdentity(previousInstance, state))
    )
      throw new Error(
        "The released host did not confirm its version, source, and the same instance and conversation. The previous host is being restored.",
      );
    if (!previousInstance?.chatEnvironmentId) {
      // Initialize only the chosen host's own backend. Provider selection/login remains explicit.
      const response = await fetch(`${origin}/api/chat/setup`, {
        method: "POST",
        headers: { Origin: origin, "content-type": "application/json", "x-tot-request": "1" },
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(
          "The chosen host could not initialize Tot Chat. The previous host is being restored.",
        );
      }
      await response.body?.cancel();
    }
    await writeFile(
      receiptPath,
      JSON.stringify(
        {
          product: "Tot",
          version: metadata.version,
          sourceCommit: metadata.sourceCommit,
          root: destination,
          unitSha256: hash(text),
          origin,
          port,
          dataDir,
          servicePath,
          environment: preservedEnvironment,
          instanceId: state.instanceId,
          chatEnvironmentId: state.chatEnvironmentId,
          workerEnvironmentId: state.workerEnvironmentId,
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
    if (heldBackend) await releaseUpdateHold(heldBackend, metadata);
    if (legacyUnit) await removeLegacyUnits(legacyUnitPath, legacyNativeUnitPath);
    // The backups only let a failed install restore the previous state. Once this install has
    // succeeded, they and every earlier copy are just disk; keep only what this install runs on.
    await pruneHostLeftovers({ base, destination, runtime: installedRuntime }).catch(() => {});
    progress("ready");
    return {
      origin,
      version: metadata.version,
      reusedState: Boolean(previousInstance),
      instanceId: typeof state.instanceId === "string" ? state.instanceId : undefined,
    };
  } catch (error) {
    progress("restoring");
    store?.db.close();
    try {
      if (switched) await serviceStop("tot-local.service");
      if (runtimeAttempted) {
        await serviceStop("tot-chat.service");
      }
      for (const item of snapshots) {
        if (!runtimeAttempted && item.path !== join(dataDir, "tot.sqlite")) continue;
        await rm(`${item.path}-wal`, { force: true });
        await rm(`${item.path}-shm`, { force: true });
        await rm(`${item.path}-journal`, { force: true });
        if (item.backup) await cp(item.backup, item.path);
        else await rm(item.path, { force: true });
      }
      if (runtimeAttempted) {
        for (const item of privateFiles) {
          if (item.text !== null) await writeFile(item.path, item.text);
          else await rm(item.path, { force: true });
        }
        if (nativeUnitBefore !== null)
          await writeFile(nativeUnitPath, nativeUnitBefore, { mode: 0o600 });
        else await rm(nativeUnitPath, { force: true });
      }
      if (configBefore !== null) await writeFile(config, configBefore, { mode: 0o600 });
      else await rm(config, { force: true });
      if (switched && originalUnit) await writeFile(unitPath, originalUnit, { mode: 0o600 });
      else if (switched) await rm(unitPath);
      await serviceReload();
      if (heldBackend) await releaseUpdateHold(heldBackend, metadata);
      if (nativeStateBefore === "active" || (legacyUnit && legacyNativeUnit))
        await serviceStart("tot-chat.service", legacy);
      if (
        currentState === "active" ||
        legacyUnit ||
        (error instanceof HostUpdateBusyError && previousInstance && originalUnit)
      )
        await serviceStart("tot-local.service", legacy);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        `Host activation and automatic restoration failed. Private backups are retained at ${backups}.`,
      );
    }
    if (error instanceof HostUpdateBusyError && previousInstance && originalUnit) {
      if (error instanceof ProviderSessionUpdatePending) return providerSessionWait(error);
      if (error.decision && updateAttempt?.phase === "installing" &&
          updateAttempt.version === metadata.version &&
          (!updateAttempt.sourceCommit || updateAttempt.sourceCommit === metadata.sourceCommit))
        await recordHostUpdateDecision(dataDir, updateAttempt.id, error.decision).catch(() => {});
      return deferred(error.message);
    }
    throw error;
  }
}
async function withoutSupervisor<T>(work: () => Promise<T>) {
  const previous = process.env.TOT_SUPERVISOR;
  delete process.env.TOT_SUPERVISOR;
  try {
    return await work();
  } finally {
    if (previous !== undefined) process.env.TOT_SUPERVISOR = previous;
  }
}

/** The systemd or launchd units the app's supervisor replaced, and their saved copies. */
async function removeLegacyUnits(...units: string[]) {
  for (const unit of units) {
    await rm(unit, { force: true });
    const directory = dirname(unit);
    const name = unit.slice(directory.length + 1);
    for (const entry of await readdir(directory).catch(() => []))
      if (entry.startsWith(`${name}.backup-`) || entry.startsWith(`${name}.next-`))
        await rm(join(directory, entry), { force: true });
  }
  await serviceReload(null);
}

/**
 * Deletes earlier host releases, every install backup and engine copies the installed runtime
 * no longer uses. Each update used to leave all of these behind.
 */
export async function pruneHostLeftovers(input: {
  base: string;
  destination: string;
  runtime?: { distribution?: string; executable?: string } | null;
}) {
  await rm(join(input.base, "backups"), { recursive: true, force: true });
  const releases = join(input.base, "releases");
  for (const entry of await readdir(releases).catch(() => []))
    if (resolve(releases, entry) !== resolve(input.destination))
      await rm(join(releases, entry), { recursive: true, force: true });
  const distribution = input.runtime?.distribution;
  if (distribution && resolve(distribution) !== resolve(input.destination, "runtime/tot-chat")) {
    const runtimes = dirname(distribution);
    for (const entry of await readdir(runtimes).catch(() => []))
      if (resolve(runtimes, entry) !== resolve(distribution))
        await rm(join(runtimes, entry), { recursive: true, force: true });
  }
  const executable = input.runtime?.executable;
  if (executable) {
    const owned = dirname(executable);
    for (const entry of await readdir(owned).catch(() => []))
      if (entry.startsWith("tot-chat-launcher-") && resolve(owned, entry) !== resolve(executable))
        await rm(join(owned, entry), { force: true });
  }
}

export async function prepareHostQuit(instanceId: string, root = resolve(import.meta.dirname, "..")) {
  const directory = supervisorDirectory();
  if (!directory) throw new Error("The hosting app does not own this Tot service.");
  const owner = appHostOwner(
    JSON.parse(await readFile(join(directory, "../installation.json"), "utf8")),
    await readFile(serviceFile("tot-local.service"), "utf8"),
  );
  if (owner.instanceId !== instanceId) throw new Error("The local Tot host changed.");
  const store = new Store(owner.dataDir, { readOnly: true });
  try {
    const runtime = store.get("chat-t3-runtime");
    const ownedChat = runtime && store.get("coordinator-backend") === "tot-t3";
    const boundary = new TotChatRuntime(store, owner.dataDir, root);
    const check = async () => {
      if (ownedChat && await serviceStatus("tot-chat.service") === "active")
        await boundary.updateBoundary(runtime, { forQuit: true });
    };
    // Don't disconnect devices just to discover a running turn. Recheck after intake
    // closes so an input accepted after the first check cannot race a successful quit.
    await check();
    await serviceStop("tot-local.service");
    try {
      if (await serviceStatus("tot-local.service") !== "inactive")
        throw new Error("Tot intake did not stop.");
      await check();
    } catch (error) {
      await serviceStart("tot-local.service");
      throw error;
    }
  } finally {
    store.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--prepare-quit") {
    try {
      await prepareHostQuit(process.argv[3]);
    } catch (error) {
      console.log(JSON.stringify(error instanceof HostUpdateBusyError
        ? "Tot is still working or waiting for a decision. Try quitting when it’s idle."
        : "Tot couldn’t verify that the host is safe to stop. Check the host connection and try again."));
      process.exitCode = 1;
    }
  } else {
    const result = await installHost(undefined, (stage) => {
      process.stderr.write(`tot-host-stage:${stage}\n`);
    }, process.argv[2] === "--stable-return");
    console.log(JSON.stringify(result));
  }
}
