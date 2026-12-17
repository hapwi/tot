// @effect-diagnostics-next-line nodeBuiltinImport:off -- Exercise the native process against a real HTTP socket and observe disconnects.
import { spawn } from "node:child_process";
import { once } from "node:events";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Exercise the native process against a real HTTP socket and observe disconnects.
import { createServer } from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, type OrchestratorMcpThreadReadInput, OrchestratorMcpThreadReadResult, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";
import { readThreadWindow } from "../../../../../src/thread-window.ts";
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
  expectMessages = false,
) {
  const readable = process.env.TOT_WORKER_FIRST_OPEN === "1";
  const delay = Number(process.env.TOT_WORKER_FIRST_OPEN_DELAY_MS ?? 450);
  const layer = Mcp.layer.pipe(Layer.provide(Layer.mergeAll(
    NodeCrypto.layer,
    Layer.mock(Threads.ThreadManagementService)({
      getThreadShell: (threadId) => store.getThreadShell(threadId).pipe(Effect.orDie, Effect.withSpan("fixture.shell")),
      // The fixture uses an already hydrated thread, with no legacy import.
      getProjectThreadRecords: ({ threadId }, fields, filter) => store.getThreadRecords(threadId, fields, filter)
        .pipe(Effect.orDie, Effect.tap((records) => {
          const count = (key: string) => {
            const rows = Reflect.get(records, key);
            return Array.isArray(rows) ? rows.length : 0;
          };
          return Effect.annotateCurrentSpan({
            "metadata.runs": count("runs"),
            "metadata.requests": count("runtimeRequests"),
            "metadata.transfers": count("contextTransfers"),
          });
        }), Effect.withSpan("fixture.metadata")),
      getThreadRecords: (...args) => store.getThreadRecords(...args).pipe(Effect.orDie),
      getTimelinePage: (...args) => store.getTimelinePage(...args).pipe(Effect.orDie, Effect.withSpan("fixture.page")),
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
  const scopedStore = (spans: Tracer.Span[]) => ({
    connection: () => ({ owner: "tot" }),
    call: async (_: string, input: OrchestratorMcpThreadReadInput) => {
      const tracer = Tracer.make({
        span(options) {
          const span = Tracer.nativeTracer.span(options);
          if (options.name.startsWith("fixture.") || options.name === "ProjectionStore.readLocalTranscriptPage")
            spans.push(span);
          return span;
        },
      });
      const result = await Effect.runPromise(service.readThread({
        environmentId: EnvironmentId.make("worker-history-fixture"),
        requestNamespace: "worker-history-fixture", thread: undefined, client: undefined,
        capabilities: new Set(["orchestration"]), issuedAt: 1,
      }, { ...input, threadId }).pipe(Effect.withSpan("fixture.read"), Effect.withTracer(tracer)));
      return encode(result);
    },
  } as unknown as Parameters<typeof readThreadWindow>[0]);
  let errors = 0;
  let aborted = 0;
  const firstRequests = new Set<string>();
  const server = createServer(async (req, res) => {
    const start = performance.now();
    const url = new URL(req.url!, "http://fixture");
    const worker = url.searchParams.get("threadId");
    const before = url.searchParams.get("beforePosition");
    const messages = url.searchParams.get("detail") === "messages";
    try {
      if (url.pathname !== "/api/agent" || url.searchParams.get("view") !== "worker-progress")
        return res.writeHead(404).end();
      if (readable && (worker === "child" || worker === "rapid") && !firstRequests.has(worker)) {
        if (before !== null || messages !== expectMessages) throw new Error(`Wrong first request for ${worker}`);
        firstRequests.add(worker);
      }
      if (worker === "slow-a" || worker === "slow-b") {
        await new Promise<void>((resolve) => {
          // @effect-diagnostics-next-line globalTimers:off -- The HTTP close callback cancels this wall-clock timeout.
          const timer = setTimeout(resolve, delay);
          res.once("close", () => {
            if (!res.writableEnded) ++aborted;
            clearTimeout(timer);
            resolve();
          });
        });
        if (res.destroyed) return;
      }
      const long = worker === "child" || worker === "rapid";
      const spans: Tracer.Span[] = [];
      const data = long ? await readThreadWindow(scopedStore(spans), threadId, {
        workerProgress: true, workerMessages: readable && messages, recent: before === null,
        ...(before === null ? {} : { beforePosition: Number(before) }),
      }) : {
        items: worker === "other" ? [{ type: "assistant_message", itemId: "other-reply", text: "Another conversation" }] : [],
        historyBefore: null,
      };
      if (baseline && "earlierConversation" in data) delete data.earlierConversation;
      const body = JSON.stringify(data);
      res.writeHead(200, { "content-type": "application/json" }).end(body);
      const ms = (name: string) => {
        const status = spans.find((span) => span.name === name)?.status;
        return status?._tag === "Ended" ? (Number(status.endTime - status.startTime) / 1e6).toFixed(2) : "0";
      };
      const counts = Object.fromEntries(spans.flatMap((span) =>
        [...span.attributes].filter(([key]) => key.startsWith("history.") || key.startsWith("metadata."))));
      process.stdout.write(`fixture ${baseline ? "full index" : "indexed tail"} ${worker} ${before === null ? "recent" : "earlier"} ${messages ? "messages" : "activity"}: ` +
        `page ${ms("fixture.page")} ms, read ${ms("fixture.read")} ms, ` +
        `shell ${ms("fixture.shell")} ms, metadata ${ms("fixture.metadata")} ms, ` +
        `HTTP ${(performance.now() - start).toFixed(2)} ms, ${Buffer.byteLength(body)} B, ${JSON.stringify(counts)}\n`);
    } catch (error) {
      ++errors;
      process.stderr.write(String(error) + "\n");
      res.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing loopback address");
    const [exit] = await once(spawn(executable, ["--ignored", "--nocapture",
      readable ? "worker_first_readable_text_fixture" : "worker_history_loopback_navigation"], {
      stdio: "inherit",
      env: {
        ...process.env, TOT_WORKER_HISTORY_FIXTURE_URL: `http://127.0.0.1:${address.port}`,
        ...(baseline ? { TOT_WORKER_HISTORY_BASELINE: "1" } : {}),
      },
    }), "exit");
    if (exit !== 0 || errors) throw new Error(`Worker navigation fixture: exit ${exit}, ${errors} HTTP errors`);
    if (readable) {
      if (firstRequests.size !== 2) throw new Error("Both cold requests must reach the backend");
      process.stdout.write(`fixture complete cap=${delay}ms aborted=${aborted} errors=${errors}\n`);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
