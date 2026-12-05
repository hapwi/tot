import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, type OrchestratorMcpThreadReadInput, OrchestratorMcpThreadReadResult, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { readThreadWindow } from "../../../../../src/thread-window.ts";
import type { T3 } from "../../../../../src/t3.ts";
import * as Mcp from "../mcp/OrchestratorMcpService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Adapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Scheduled from "../scheduledTasks/ScheduledTaskService.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as Settings from "../serverSettings.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";

export async function runWorkerHistoryLoopback(
  executable: string,
  store: ProjectionStoreV2Shape,
  threadId: ThreadId,
  baseline: boolean,
) {
  let pageMs = 0;
  const layer = Mcp.layer.pipe(Layer.provide(Layer.mergeAll(
    NodeCrypto.layer,
    Layer.mock(Threads.ThreadManagementService)({
      getThreadShell: store.getThreadShell,
      // The fixture uses an already hydrated thread, with no legacy import.
      getProjectThreadRecords: ({ threadId }, fields, filter) => store.getThreadRecords(threadId, fields, filter)
        .pipe(Effect.orDie),
      getThreadRecords: (...args) => store.getThreadRecords(...args).pipe(Effect.orDie),
      getTimelinePage: (...args) => Effect.gen(function* () {
        const start = performance.now();
        const page = yield* store.getTimelinePage(...args).pipe(Effect.orDie);
        pageMs = performance.now() - start;
        return page;
      }),
    }),
    Layer.mock(Providers.ProviderRegistry)({}),
    Layer.mock(Adapters.ProviderAdapterRegistryV2)({}),
    Layer.mock(Launch.ThreadLaunchService)({}),
    Layer.mock(Projects.ProjectService)({}),
    Layer.mock(Scheduled.ScheduledTaskService)({}),
    Layer.mock(Secrets.SecretRequests)({}),
    Layer.mock(Git.GitVcsDriver)({}),
    Settings.layerTest(),
  )));
  const service = await Effect.runPromise(Effect.gen(function* () {
    return yield* Mcp.OrchestratorMcpService;
  }).pipe(Effect.provide(layer)));
  const encode = Schema.encodeSync(OrchestratorMcpThreadReadResult);
  let projectionMs = 0;
  const scopedStore = {
    connection: () => ({ owner: "tot" }),
    call: async (_: string, input: OrchestratorMcpThreadReadInput) => {
      const start = performance.now();
      const result = await Effect.runPromise(service.readThread({
        environmentId: EnvironmentId.make("worker-history-fixture"),
        requestNamespace: "worker-history-fixture", thread: undefined, client: undefined,
        capabilities: new Set(["orchestration"]), issuedAt: 1,
      }, { ...input, threadId }));
      projectionMs = performance.now() - start;
      return encode(result);
    },
  } as unknown as T3;
  let errors = 0;
  const server = createServer(async (req, res) => {
    const start = performance.now();
    const url = new URL(req.url!, "http://fixture");
    const worker = url.searchParams.get("threadId");
    const before = url.searchParams.get("beforePosition");
    try {
      if (url.pathname !== "/api/agent" || url.searchParams.get("view") !== "worker-progress")
        return res.writeHead(404).end();
      const data = worker === "child" ? await readThreadWindow(scopedStore, threadId, {
        workerProgress: true, recent: before === null,
        ...(before === null ? {} : { beforePosition: Number(before) }),
      }) : {
        items: worker === "other" ? [{ type: "assistant_message", itemId: "other-reply", text: "Another conversation" }] : [],
        historyBefore: null,
      };
      if (baseline && "earlierConversation" in data) delete data.earlierConversation;
      const body = JSON.stringify(data);
      res.writeHead(200, { "content-type": "application/json" }).end(body);
      console.log(`fixture ${baseline ? "full index" : "indexed tail"} ${worker} ${before === null ? "recent" : "earlier"}: ` +
        `page ${worker === "child" ? pageMs.toFixed(2) : "0"} ms, ` +
        `read ${worker === "child" ? projectionMs.toFixed(2) : "0"} ms, ` +
        `HTTP ${(performance.now() - start).toFixed(2)} ms, ${Buffer.byteLength(body)} B`);
    } catch (error) {
      ++errors;
      console.error(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing loopback address");
    const [exit] = await once(spawn(executable, ["--ignored", "--nocapture", "worker_history_loopback_navigation"], {
      stdio: "inherit",
      env: {
        ...process.env, TOT_WORKER_HISTORY_FIXTURE_URL: `http://127.0.0.1:${address.port}`,
        ...(baseline ? { TOT_WORKER_HISTORY_BASELINE: "1" } : {}),
      },
    }), "exit");
    if (exit !== 0 || errors) throw new Error(`Worker navigation fixture: exit ${exit}, ${errors} HTTP errors`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
