import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { hostBundleFiles } from "../scripts/host-bundle.ts";
import {
  hostUpdateAvailable,
  readHostInstallation,
  startHostService,
} from "./fixtures/desktop-contracts/host-startup.ts";
import { serviceConnection } from "./fixtures/desktop-contracts/service-startup.ts";

test("released host source loads host links without the development checkout", async (t) => {
  const output = await mkdtemp(join(tmpdir(), "tot-host-module-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const root = resolve(import.meta.dirname, "..");
  const files = hostBundleFiles(root);
  for (const name of [
    "src/server.ts",
    "scripts/desktop-host-session.ts",
    "scripts/desktop-service.ts",
    "scripts/host-install.ts",
    "scripts/node-runtime.ts",
    "scripts/pair-machine.ts",
    "scripts/routine-webhook-relay.ts",
    "backend/packages/contracts/src/projectWorkerUpdate.ts",
    "backend/packages/shared/src/idleThreadDeletion.ts",
    "backend/packages/shared/src/projectWorkerQuestion.ts",
    "backend/packages/shared/src/totGroupThread.ts",
    "backend/packages/shared/src/totOutcome.ts",
    "backend/packages/shared/src/workerActivityText.ts",
    "vendor/hapstack/LICENSE",
  ])
    assert.ok(files.includes(name), name);
  for (const name of [
    "scripts/desktop-build.ts",
    "scripts/release-smoke.ts",
    "scripts/tot-chat-runtime-package.ts",
    "network/tailnet/main.go",
    "network/tailnet/main_test.go",
  ])
    assert.ok(!files.includes(name), name);
  for (const name of files) {
    await mkdir(dirname(join(output, name)), { recursive: true });
    await cp(join(root, name), join(output, name));
  }
  const { workerActivityText } = await import(
    pathToFileURL(join(output, "backend/packages/shared/src/workerActivityText.ts")).href
  );
  assert.equal(workerActivityText("TOKEN=fixture-secret").text, "TOKEN=[redacted]");
  const host = await import(pathToFileURL(join(output, "src/host-links.ts")).href);
  assert.equal(typeof host.TotHostLinks, "function");
  const { personaMessageId } = await import(
    pathToFileURL(join(output, "src/chat/persona-threads.ts")).href
  );
  assert.equal(typeof personaMessageId, "function");
  const { authorizeProjectRecovery } = await import(
    pathToFileURL(join(output, "src/chat/project-limit-recovery.ts")).href
  );
  assert.equal(typeof authorizeProjectRecovery, "function");
  const { readTotPullRequest } = await import(
    pathToFileURL(join(output, "src/chat/pull-request-tools.ts")).href
  );
  assert.equal(typeof readTotPullRequest, "function");
  const { nativeTotToolName } = await import(
    pathToFileURL(join(output, "src/chat/tot-tool-catalog.ts")).href
  );
  assert.equal(nativeTotToolName("tot_queue"), "t3_queue");
  const { speechUnits } = await import(pathToFileURL(join(output, "src/voice/speakable.ts")).href);
  assert.deepEqual(speechUnits("The build passed.", true), ["The build passed."]);
  const { callShadcnTool } = await import(pathToFileURL(join(output, "src/shadcn-skill.ts")).href);
  const skill = await callShadcnTool("tot_shadcn_skill", {});
  assert.match(skill.content[0].text, /name: shadcn/);
  assert.match(skill.structuredContent.source, /github\.com\/shadcn-ui\/ui\/blob\/[0-9a-f]{40}/);
  assert.match(await readFile(join(output, "vendor/shadcn/LICENSE.md"), "utf8"), /MIT License/);
  // Load the actual packaged IPC entrypoint without acquiring a host. Stop on
  // an unowned session must import cleanly and touch no installed service.
  const child = spawn(process.execPath, [join(output, "scripts/desktop-host-session.ts")], {
    cwd: output,
    env: { ...process.env, HOME: output, XDG_DATA_HOME: output, XDG_CONFIG_HOME: output },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let diagnostic = "";
  child.stderr?.on("data", (chunk) => {
    diagnostic += chunk.toString();
  });
  const exited = once(child, "exit");
  const replied = once(child, "message");
  child.send!({ id: "package-check", action: "stop" });
  const [reply] = await Promise.race([
    replied,
    exited.then(() => {
      throw Error(diagnostic);
    }),
  ]);
  // With no recorded instance the helper refuses to stop anything, so no service is touched.
  assert.deepEqual(reply, {
    id: "package-check",
    kind: "error",
    message: "Error: The hosting app has no recorded Tot instance to stop.",
  });
  // Disconnecting retries the same refused stop, so the helper exits as failed without touching a service.
  child.disconnect();
  assert.equal((await exited)[0], 1, diagnostic);
});

test("an installed local host opens and recovers by starting its service without installing an upgrade", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-host-startup-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, ".local/share/tot-host");
  await mkdir(directory, { recursive: true });
  const receipt = JSON.stringify({ version: "0.5.0-alpha.10", origin: "http://127.0.0.1:4317" });
  await writeFile(join(directory, "installation.json"), receipt);
  const installed = await readHostInstallation(home, "linux", join(home, ".local/share"));
  assert.equal(installed?.version, "0.5.0-alpha.10");
  assert.equal(hostUpdateAvailable(installed!.version, "0.6.0-alpha.4"), true);
  let running = false;
  const calls: { file: string; args: readonly string[] }[] = [];
  const service = serviceConnection({
    origin: installed!.origin,
    manageLocal: true,
    timeoutMs: 1000,
    retryMs: 1,
    fetchService: async () => {
      if (!running) throw Object.assign(Error("offline"), { cause: { code: "ECONNREFUSED" } });
      return Response.json({ preview: "desktop-only", authorizedProjectIds: [] });
    },
    startLocal: async () => {
      await startHostService("/bundled/host", async (file, args) => {
        calls.push({ file, args: args ?? [] });
        running = true;
        return { stdout: "", stderr: "" };
      });
    },
  });
  t.after(() => service.close());
  await service.connect();
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.args.join(" ").includes("serviceStart('tot-local.service')"));
  assert.ok(!calls[0]!.args.join(" ").includes("host-install"));
  assert.equal(await readFile(join(directory, "installation.json"), "utf8"), receipt);
  assert.equal(hostUpdateAvailable("0.6.0-alpha.4", "0.6.0-alpha.4"), false);
  assert.equal(hostUpdateAvailable("0.6.0-alpha.5", "0.6.0-alpha.4"), false);
});

test("host-start failures never fall back to installation and missing receipts remain missing", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-host-missing-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await readHostInstallation(home, "linux", join(home, ".local/share")), null);
  let calls = 0;
  await assert.rejects(
    startHostService("/bundled/host", async () => {
      calls++;
      throw Error("Service failed");
    }),
    /Service failed/,
  );
  assert.equal(calls, 1);
});

test("recovery leaves a deliberately stopped host to its installer and resumes after it finishes", async (t) => {
  let installing = true;
  let probes = 0;
  let starts = 0;
  let running = false;
  const service = serviceConnection({
    origin: "http://127.0.0.1:4317",
    manageLocal: true,
    timeoutMs: 300,
    retryMs: 1,
    canStartLocal: () => !installing,
    fetchService: async () => {
      if (++probes === 4) {
        assert.equal(starts, 0, "reconnect must not restart intake during installation");
        installing = false;
      }
      if (!running) throw Object.assign(Error("offline"), { cause: { code: "ECONNREFUSED" } });
      return Response.json({ preview: "desktop-only", authorizedProjectIds: [] });
    },
    startLocal: async () => {
      starts++;
      running = true;
    },
  });
  t.after(() => service.close());
  await service.connect();
  assert.equal(starts, 1, "normal service recovery remains available after installation");
});

for (const failure of ["opaque network failure", "slow starting host"])
  test(`a known installed host is started without depending on refusal encoding: ${failure}`, async (t) => {
    let starts = 0;
    const service = serviceConnection({
      origin: "http://127.0.0.1:4317",
      manageLocal: true,
      timeoutMs: 300,
      retryMs: 1,
      fetchService: async () => {
        if (!starts) {
          if (failure === "opaque network failure") throw Error("Network unavailable");
          return new Response("Starting", { status: 503 });
        }
        return Response.json({ preview: "desktop-only", authorizedProjectIds: [] });
      },
      startLocal: async () => {
        starts++;
      },
    });
    t.after(() => service.close());
    await service.connect();
    assert.equal(starts, 1);
    await service.connect();
    assert.equal(starts, 1, "an already-ready host is left running");
  });

test("stable host receipts remain valid and stable updates cannot return to the alpha series", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-stable-host-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, ".local/share/tot-host");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "installation.json"),
    JSON.stringify({ version: "0.1.0", origin: "http://127.0.0.1:4317" }),
  );
  assert.equal(
    (await readHostInstallation(home, "linux", join(home, ".local/share")))?.version,
    "0.1.0",
  );
  assert.equal(hostUpdateAvailable("0.6.0-alpha.37", "0.1.0"), true);
  assert.equal(hostUpdateAvailable("0.1.0", "0.1.1"), true);
  assert.equal(hostUpdateAvailable("0.1.0", "0.6.0-alpha.38"), false);
});
