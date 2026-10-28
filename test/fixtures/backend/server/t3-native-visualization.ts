// Runs in the owned backend with isolated test services, never a live Tot conversation.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { McpSchema, McpServer } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import * as ServerConfig from "../../config.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PreviewBrowser from "../../preview/PreviewBrowser.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import { liveThreadShell } from "../McpToolAccess.testkit.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";

const threadId = ThreadId.make("mcp-core-thread");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "mcp-core-session",
  thread: {
    threadId,
    providerSessionId: "mcp-core-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-core", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-core", version: "1" },
  },
  getClient: Effect.die("unused"),
});

it.effect("isolated Tot visualization preview and publish use native tools", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const page =
      '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:20px;font:16px system-ui;color:var(--foreground,#172133);background:var(--background,#f7f9fc)}section{max-width:620px;margin:auto}button{padding:12px 20px;border-radius:10px}output{display:block;font-size:30px;margin:16px 0}</style></head><body><section><h2>Isolated Tot visualization check</h2><p>This interactive example uses T3\'s native HTML publishing path.</p><button id="increment">Add one</button><output id="count">0</output></section><script>let count=0;document.querySelector(\'#increment\').onclick=()=>document.querySelector(\'#count\').textContent=String(++count);console.log(\'interactive example ready\');</script></body></html>';
    const preview = yield* server
      .callTool({ name: "html_preview", arguments: { html: page, width: 390 } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(preview.isError).not.toBe(true);
    expect(preview.structuredContent).toMatchObject({ width: 390 });
    const result = yield* server
      .callTool({
        name: "html_render",
        arguments: { html: page, title: "Isolated interactive example", height: 300 },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const reference = htmlRenderFromToolItem({
      toolName: "t3-code.html_render",
      output: result.structuredContent,
    });
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    expect(reference).not.toBeNull();
    if (!reference)
      return yield* Effect.die(new Error("The native tool did not publish an HTML reference."));
    const output = process.env.TOT_VISUAL_CHECK_DIR;
    if (!output)
      return yield* Effect.die(new Error("Use an isolated visualization output directory."));
    const published = yield* fs.readFileString(
      path.join(config.attachmentsDir, `${reference.attachmentId}.html`),
    );
    yield* fs.writeFileString(path.join(output, "example.html"), published);
    yield* fs.writeFileString(path.join(output, "reference.json"), JSON.stringify(reference));
    expect(reference).toMatchObject({ title: "Isolated interactive example", height: 300 });
    expect(
      htmlRenderFromToolItem({ toolName: "mcp__t3-code__html_render", output: result.content }),
    ).toEqual(reference);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerHtmlToolkit.pipe(
        Layer.provideMerge(McpServer.McpServer.layer),
        Layer.provide(PreviewBrowser.layer),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-html-render-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: () =>
              Effect.succeed(
                liveThreadShell(threadId, { activeRunId: RunId.make("mcp-core-run") }),
              ),
          }),
        ),
      ),
    ),
  ),
);
