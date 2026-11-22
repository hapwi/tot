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

const threadId = ThreadId.make("tot-chat:visual-check");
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
      '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:20px;color:var(--foreground)}section{max-width:620px;margin:auto}button{padding:12px 20px;border-radius:var(--radius)}output{display:block;font-size:30px;margin:16px 0;color:var(--chart-1)}</style></head><body><section><h2>Isolated Tot visualization check</h2><p>This interactive example uses Tot’s native HTML publishing path.</p><button id="increment">Add one</button><output id="count">0</output></section><script>let count=0;document.querySelector(\'#increment\').onclick=()=>document.querySelector(\'#count\').textContent=String(++count);console.log(getComputedStyle(document.documentElement).colorScheme);</script></body></html>';
    for (const appearance of ["dark", "light"] as const) {
      const preview = yield* server
        .callTool({ name: "html_preview", arguments: { html: page, width: 390, appearance } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(preview.isError, preview.isError ? JSON.stringify(preview.content) : "").not.toBe(true);
      expect(preview.structuredContent).toMatchObject({
        width: 390,
        consoleMessages: expect.arrayContaining([{ level: "log", text: appearance }]),
      });
    }
    const creamPage = page.replace(
      "body{margin:0",
      ":root{--paper:#fbf8f5}body{background:var(--paper);margin:0",
    );
    const cream = yield* server
      .callTool({
        name: "html_render",
        arguments: { html: creamPage, title: "Fixed cream canvas", height: 300 },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(cream.isError).toBe(true);
    expect(JSON.stringify(cream.content)).toContain("paints a custom page background on <body>");
    expect(htmlRenderFromToolItem({ toolName: "tot.html_render", output: cream })).toBeUndefined();
    const custom = yield* server
      .callTool({
        name: "html_render",
        arguments: { html: creamPage, title: "Custom mockup", height: 300, themeMode: "custom" },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(custom.isError).not.toBe(true);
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
      toolName: "tot.html_render",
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
      htmlRenderFromToolItem({ toolName: "mcp__tot__html_render", output: result.content }),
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
