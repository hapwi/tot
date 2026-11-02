import { isRecord, errorMessage } from "../src/shared/json.ts";
import { readFile, writeFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { TotChatRuntime } from "../src/chat/runtime.ts";
import { TotChatHandoff } from "../src/chat/handoff.ts";
import { serviceStoppedAfterInterrupt } from "../src/host-service.ts";

// One bounded, exact-epoch installation continuation. No user/model messages or work launches.
const exec = promisify(execFile);
const file = resolve(process.argv[2] ?? "");
const raw: unknown = JSON.parse(await readFile(file, "utf8"));
const fields = [
  "sourceCommit",
  "epoch",
  "receipt",
  "dataDir",
  "nativeUnit",
  "instanceId",
  "nativeBundle",
] as const;
if (!isRecord(raw) || fields.some((key) => typeof raw[key] !== "string" || !raw[key]))
  throw new Error("An exact owned activation plan is required.");
const plan = raw as Record<(typeof fields)[number], string> & { kind: unknown };
if (
  plan.kind !== "tot-chat-after-source-release-v1" ||
  !/^[a-f0-9]{40}$/.test(plan.sourceCommit) ||
  !plan.epoch ||
  !plan.receipt ||
  !plan.dataDir ||
  !/^tot-native-[a-f0-9]{8}\.service$/.test(plan.nativeUnit)
)
  throw new Error("An exact owned activation plan is required.");
const root = resolve(import.meta.dirname, "..");
const commit = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
if (
  commit !== plan.sourceCommit ||
  (await exec("git", ["status", "--porcelain"], { cwd: root })).stdout.trim()
)
  throw new Error(
    "The activation source changed. Preserve the plan and prepare a new exact-source continuation.",
  );
const store = new Store(plan.dataDir),
  roles = new Connections(store);
const native = new ProviderCoordinator(
  store,
  roles.worker,
  plan.dataDir,
  "http://127.0.0.1:4317",
  () => {},
);
const chat = new T3ChatCoordinator(
  store,
  roles.worker,
  plan.dataDir,
  "http://127.0.0.1:4317",
  () => {},
);
const handoff = new TotChatHandoff(
  store,
  roles,
  native,
  chat,
  new TotChatRuntime(store, plan.dataDir, root),
  () => {},
);
const record = async (value: Record<string, unknown>) => {
  const temporary = `${plan.receipt}.next`;
  await writeFile(
    temporary,
    JSON.stringify({ sourceCommit: commit, epoch: plan.epoch, ...value }, null, 2) + "\n",
    { mode: 0o600 },
  );
  await rename(temporary, plan.receipt);
};
try {
  const service = (
    await exec("systemctl", ["--user", "show", "tot-local.service", "-p", "ActiveState", "--value"])
  ).stdout.trim();
  // A requested stop can exit 130; accept only that exact interrupted state, never another failure.
  if (service !== "inactive" && !(await serviceStoppedAfterInterrupt("tot-local.service")))
    throw new Error("Tot must remain stopped until the acknowledged source releases.");
  let activated = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (
      (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim() !== commit ||
      (await exec("git", ["status", "--porcelain"], { cwd: root })).stdout.trim()
    )
      throw new Error("The source changed while waiting; prepare a new exact-source continuation.");
    if (store.get("chat-t3-runtime")?.sourceCommit !== commit)
      throw new Error("The installed Tot Chat backend is from another source commit.");
    const current = store.get("chat-handoff");
    if (
      !current ||
      current.epoch !== plan.epoch ||
      !["acknowledged", "activation-blocked"].includes(current.phase)
    )
      throw new Error("The exact migration epoch or source acknowledgement changed.");
    try {
      await handoff.activate({ epoch: plan.epoch, resume: false });
      activated = true;
      break;
    } catch (error) {
      // Only actual accepted-work quiescence is retried. Other gates stay explicit.
      if (
        !/Accepted worker .+ is still active or waiting\.|Coordinator .+ is still active or waiting\./.test(
          errorMessage(error),
        )
      )
        throw error;
      await record({
        phase: "waiting-for-source-release",
        reason: errorMessage(error),
        observedAt: new Date().toISOString(),
        writerOwnership: {
          checkout: "released",
          activation: "owned by this exact one-shot continuation",
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  if (!activated)
    throw new Error(
      "The source did not reach quiescence within the bounded continuation. Tot remains stopped; rerun the same exact plan after resolving its actual gate.",
    );
  await exec("systemctl", ["--user", "start", "tot-local.service"]);
  let state: unknown;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch("http://127.0.0.1:4317/api/state", {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        state = await response.json();
        break;
      }
    } catch {
      /* Actual service startup only, no synthetic chat. */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (
    !isRecord(state) ||
    !isRecord(state.service) ||
    !isRecord(state.coordinator) ||
    state.service.sourceCommit !== commit ||
    state.service.sourceDirty !== false ||
    state.instanceId !== plan.instanceId ||
    state.coordinator.backend !== "tot-t3"
  )
    throw new Error(
      "The installed Tot service has not confirmed the exact new source, instance and chat backend.",
    );
  // The prepared native service points at the newly installed launcher, preserving its user profile.
  await exec("systemctl", ["--user", "start", plan.nativeUnit]);
  const nativePid = Number(
    (
      await exec("systemctl", ["--user", "show", plan.nativeUnit, "-p", "MainPID", "--value"])
    ).stdout.trim(),
  );
  const servicePid = Number(
    (
      await exec("systemctl", ["--user", "show", "tot-local.service", "-p", "MainPID", "--value"])
    ).stdout.trim(),
  );
  if (!(nativePid > 0 && servicePid > 0))
    throw new Error("A Tot process did not remain active after launch.");
  await record({
    phase: "activated-and-relaunched",
    sourceAck: store.get("chat-handoff")?.sourceAck,
    activatedAt: store.get("chat-handoff")?.activatedAt,
    instanceId: state.instanceId,
    coordinator: {
      backend: state.coordinator.backend,
      session: state.coordinator.session,
      selection: state.coordinator.selection,
    },
    native: { unit: plan.nativeUnit, pid: nativePid, bundle: plan.nativeBundle },
    service: { unit: "tot-local.service", pid: servicePid, identity: state.service },
    userAcceptance:
      "not performed; no synthetic messages, tests, browser correctness checks or worker launches",
    writerOwnership:
      "ALL source/build/package/install/activation writer ownership released; no pending continuation",
  });
} catch (error) {
  await record({
    phase: "blocked",
    reason: errorMessage(error),
    observedAt: new Date().toISOString(),
    writerOwnership:
      "ALL writer ownership released; this continuation has ended without bypassing its gate",
  });
  process.exitCode = 1;
} finally {
  native.close();
  chat.close();
  store.db.close();
}
