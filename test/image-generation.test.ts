import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { imageGenerationState, activeImageGenerations } from "../src/shared/image-generation.ts";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { publicChatActivity } from "../src/chat/activity.ts";
import { PersonaThreads } from "../src/chat/persona-threads.ts";

test("image progress recognizes native tool identity, never prose, titles or shell guesses", () => {
  for (const toolName of [
    "image_gen.imagegen",
    "image_gen",
    "image_edit",
    "image_generate",
    "image_generation",
    "image_gen__imagegen",
    "mcp__image_gen__imagegen",
  ])
    assert.deepEqual(imageGenerationState({ type: "dynamic_tool", toolName, status: "running" }), {
      status: "running",
    });
  for (const item of [
    {
      type: "assistant_message",
      toolName: "image_gen.imagegen",
      status: "running",
      text: "Generating an image",
    },
    {
      type: "command_execution",
      toolName: "image_gen.imagegen",
      status: "running",
      input: "image_gen.imagegen()",
    },
    ...[
      "image_search",
      "open_image",
      "html_render",
      "not_image_gen",
      "untrusted.image_gen.imagegen",
      "image_gen.imagegen extra",
      null,
    ].map((toolName) => ({
      type: "dynamic_tool",
      toolName,
      status: "running",
      title: "Creating image",
      input: { prompt: "image_gen.imagegen" },
    })),
  ])
    assert.equal(imageGenerationState(item), null);
});

test("one image operation follows exact lifecycle statuses without exposing private tool fields", () => {
  for (const [native, status] of [
    ["idle", "pending"],
    ["pending", "pending"],
    ["waiting", "pending"],
    ["running", "running"],
    ["completed", "completed"],
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["interrupted", "cancelled"],
  ]) {
    const item = {
      id: "image",
      type: "dynamic_tool",
      toolName: "image_gen.imagegen",
      status: native,
      input: { prompt: "PRIVATE PROMPT" },
      output: "PRIVATE OUTPUT",
    };
    assert.deepEqual(imageGenerationState(item), { status });
    assert.doesNotMatch(JSON.stringify(imageGenerationState(item)), /PRIVATE/);
  }
  assert.equal(
    imageGenerationState({ type: "dynamic_tool", toolName: "image_gen.imagegen", status: "maybe" }),
    null,
  );
});

test("Tot's live chat activity reports generating only for a running native image tool", () => {
  const item = { id: "tool", type: "dynamic_tool", toolName: "image_gen.imagegen", prompt: "PRIVATE" };
  for (const status of ["pending", "running", "completed", "failed", "cancelled"]) {
    const activity = publicChatActivity({ ...item, status }, null, "2026-12-04T00:00:00Z");
    assert.equal(activity?.generatingImage, status === "running" ? true : undefined);
    assert.doesNotMatch(JSON.stringify(activity), /PRIVATE/);
  }
  assert.equal(publicChatActivity({ ...item, toolName: "image_search", status: "running" }, null, "")?.generatingImage, undefined);
});

test("persona image metadata retains only active native operations and exact ownership", () => {
  const tool = {
    id: "image",
    type: "dynamic_tool",
    toolName: "image_gen.imagegen",
    status: "running",
    input: { prompt: "PRIVATE" },
  };
  assert.deepEqual(
    activeImageGenerations(
      [
        tool,
        { ...tool, id: "finished", status: "completed" },
        { ...tool, id: "failed", status: "failed" },
        { ...tool, id: "other", toolName: "image_search" },
      ],
      "persona-thread",
      "main-request",
    ),
    [
      {
        id: "image",
        status: "running",
        threadId: "persona-thread",
        sourceMessageId: "main-request",
      },
    ],
  );
  assert.deepEqual(activeImageGenerations([{ ...tool, id: undefined }], "persona-thread"), []);
});

test("existing persona projection checks expose image activity then clear it on completion and stop", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-image-activity-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "designer", name: "Designer", instructions: "Create requested images." });
  const projection: {
    runs: { id: string; status: string; userMessageId?: string }[];
    turnItems: Record<string, unknown>[];
  } = { runs: [], turnItems: [] };
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: {
      request: async (_tag: string, { threadId }: { threadId: string }) => ({
        ...projection, thread: { id: threadId },
      }),
    },
    command: async () => {},
    recordFact: async () => ({}),
  };
  const threads = new PersonaThreads(main as never, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const sent = await threads.send("designer", "Create the requested image", "main-request");
  const check = () => (threads as unknown as { check(): Promise<void> }).check();
  projection.runs = [{ id: "run", status: "running", userMessageId: sent.messageId }];
  projection.turnItems = [
    {
      id: "image",
      type: "dynamic_tool",
      runId: "run",
      toolName: "image_gen.imagegen",
      status: "running",
      input: { prompt: "PRIVATE" },
      output: "PRIVATE",
    },
  ];
  await check();
  assert.deepEqual(threads.activity("designer").imageGenerations, [
    { id: "image", status: "running", threadId: sent.threadId, sourceMessageId: "main-request" },
  ]);
  assert.doesNotMatch(JSON.stringify(threads.activity("designer").imageGenerations), /PRIVATE/);
  projection.turnItems[0]!.status = "completed";
  await check();
  assert.deepEqual(threads.activity("designer").imageGenerations, []);
  projection.turnItems[0]!.status = "running";
  await check();
  assert.equal(threads.activity("designer").imageGenerations.length, 1);
  projection.runs[0]!.status = "cancelled";
  await check();
  assert.deepEqual(threads.activity("designer").imageGenerations, []);
  assert.equal(threads.activity("designer").working, false);
});

test("personas relay owned public image refs even without text and never duplicate progress images in the final reply", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-image-relay-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "designer", name: "Designer", instructions: "Create requested images." });
  const projection: {
    runs: Record<string, unknown>[];
    turnItems: Record<string, unknown>[];
    messages: Record<string, unknown>[];
  } = { runs: [], turnItems: [], messages: [] };
  const facts: { messageId: string; text: string; attachments?: unknown[] }[] = [];
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: {
      request: async (_tag: string, { threadId }: { threadId: string }) => ({
        ...projection, thread: { id: threadId },
      }),
    },
    command: async () => {},
    recordFact: async (fact: (typeof facts)[number]) => {
      facts.push(fact);
      return {};
    },
  };
  const threads = new PersonaThreads(main as never, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const progressFirst of [false, true]) {
    const suffix = progressFirst ? "progress" : "final";
    const sent = await threads.send("designer", "Create the requested image", `source-${suffix}`);
    const check = () => (threads as unknown as { check(): Promise<void> }).check();
    projection.runs = [
      {
        id: suffix,
        status: progressFirst ? "running" : "completed",
        userMessageId: sent.messageId,
      },
    ];
    projection.turnItems = progressFirst
      ? [
          {
            id: "image-message",
            messageId: "public-image",
            type: "assistant_message",
            runId: suffix,
            text: "",
            streaming: false,
          },
        ]
      : [];
    const image = {
      type: "image",
      id: `image-${suffix}`,
      name: "Generated image.png",
      mimeType: "image/png",
      sizeBytes: 2048,
    };
    projection.messages = [
      {
        id: "public-image",
        role: "assistant",
        runId: suffix,
        text: "",
        streaming: false,
        attachments: [{ ...image, privateUrl: "PRIVATE" }],
      },
      {
        id: "old-image",
        role: "assistant",
        runId: "unrelated",
        text: "",
        streaming: false,
        attachments: [{ ...image, id: "unrelated-image" }],
      },
      {
        id: "user-image",
        role: "user",
        runId: suffix,
        text: "",
        streaming: false,
        attachments: [{ ...image, id: "user-input-image" }],
      },
    ];
    const before = facts.length;
    await check();
    assert.deepEqual(facts[before]?.attachments, [image]);
    assert.equal(facts[before]?.text.trim(), "[[act-as:designer]]");
    assert.doesNotMatch(JSON.stringify(facts), /PRIVATE|unrelated-image|user-input-image/);
    if (progressFirst) {
      await check();
      assert.equal(facts.length, before + 1, "an unchanged projection does not repeat an image");
      projection.runs[0]!.status = "completed";
      await check();
      assert.equal(
        facts.length,
        before + 1,
        "completion does not repost an already delivered image or an empty reply",
      );
      const result = store.get<{ messageId: string; delivered: boolean }>(
        `act-as-result:${sent.messageId}`,
      );
      assert.equal(result?.delivered, true);
      assert.equal(
        result?.messageId,
        facts[before]?.messageId,
        "completion retains the original image delivery receipt",
      );
    }
    assert.equal(threads.activity("designer").working, false);
    assert.equal(
      store.get(`act-as-outcome:${sent.messageId}`),
      "completed",
      "an attachment-only result is a real reply",
    );
  }
});

test("image progress renders one shimmer surface naming the project bot or Tot", async () => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { fileURLToPath } = await import("node:url");
  const cacheDir = mkdtempSync(join(tmpdir(), "tot-image-render-"));
  const server = await createServer({
    cacheDir,
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    optimizeDeps: { noDiscovery: true, entries: [] },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
  try {
    const { ImageGenerationCard } = await server.ssrLoadModule(
      "/src/components/chat/image-generation.tsx",
    );
    const render = (props: Record<string, unknown>) =>
      renderToStaticMarkup(createElement(ImageGenerationCard, props));
    const bot = render({ state: { status: "running" }, personaName: "Hapstack", animate: true });
    assert.match(bot, /Creating image/);
    assert.match(bot, /data-slot="image-generation-sender"[^>]*>Hapstack</);
    assert.match(bot, /data-motion="on"/);
    assert.equal(bot.match(/tot-image-generation-sweep/g)?.length, 1, "keeps the shimmer");
    assert.doesNotMatch(bot, /data-slot="card/, "one surface, no nested cards");
    assert.equal(bot.match(/border-border/g)?.length, 1, "a single bordered surface");
    const own = render({ state: { status: "pending" } });
    assert.match(own, /Preparing image/);
    assert.match(own, /data-slot="image-generation-sender"[^>]*>Tot</);
    assert.match(render({ state: { status: "completed" }, personaName: "Hapstack" }), /Image generated · <span[^>]*>Hapstack</);
    assert.match(render({ state: { status: "completed" } }), /Image generated · <span[^>]*>Tot</);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("a finished relay previews a generated image once and keeps distinct images and files", async () => {
  const { inlineGeneratedImageAttachments } = await import("../web/src/lib/chat/image-links.ts");
  const image = (id: string, name: string) => ({ id, name, type: "image", mimeType: "image/png" });
  const generated = image("generated", "Generated image.png");
  const second = image("generated-2", "Generated image 2.png");
  const screenshot = image("screenshot", "panel.png");
  const file = { id: "notes", name: "notes.md", type: "file", mimeType: "text/markdown" };
  const link = "/home/u/.codex/generated_images/thread/exec-1.png";
  const relay = `Here it is: [exec-1.png](${link})`;
  assert.deepEqual(
    [...inlineGeneratedImageAttachments(relay, [generated, screenshot, file])],
    ["generated"],
    "the attachment matching the inline generated link becomes file access only",
  );
  assert.deepEqual(
    [...inlineGeneratedImageAttachments(`![render](file://${link})\n${relay}`, [generated, second])],
    ["generated"],
    "the same generated file referenced twice still matches one attachment",
  );
  assert.deepEqual(
    [...inlineGeneratedImageAttachments(relay, [generated, second])],
    ["generated"],
    "an additional generated image keeps its own preview",
  );
  for (const text of [
    "Here it is.",
    "[panel](/tmp/panel.png)",
    "[remote](https://example.com/generated_images/a.png)",
    "`" + `[exec-1.png](${link})` + "`",
    "```\n" + `[exec-1.png](${link})` + "\n```",
  ])
    assert.equal(inlineGeneratedImageAttachments(text, [generated]).size, 0, text);
  assert.equal(inlineGeneratedImageAttachments(relay, [screenshot, file]).size, 0);
});
