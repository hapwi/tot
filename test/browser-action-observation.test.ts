import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  browserActionTool,
  prepareBrowserAction,
  runBrowserAction,
} from "../src/chat/browser-actions.ts";
import { browserTiming } from "../src/chat/browser-performance.ts";
import { BrowserHeldByUser } from "../src/desktop-browser.ts";
import { totBrowserTools } from "../src/chat/tot-browser.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { McpTool, McpResult } from "../src/shared/worker-mcp.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeProjection, nativeProviderThread, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

const fields: Record<string, Record<string, unknown>> = {
  click: { locator: { type: "string" }, button: { enum: ["left", "right", "middle"] }, x: { type: "number" }, y: { type: "number" } },
  type: { locator: { type: "string" }, text: { type: "string" }, clear: { type: "boolean" } },
  press: { key: { type: "string" } },
  hover: { locator: { type: "string" } },
  select: { locator: { type: "string" }, values: { type: "array" } },
  scroll: { deltaY: { type: "number" } },
  navigate: { url: { type: "string" }, readiness: { enum: ["load", "domContentLoaded", "none"] } },
  resize: { mode: { enum: ["fill", "freeform", "preset"] }, width: { type: "number" }, height: { type: "number" } },
  wait_for: {
    locator: { type: "string" },
    selector: { type: "string" },
    text: { type: "string" },
    urlIncludes: { type: "string" },
    timeoutMs: { type: "number" },
  },
  snapshot: {
    includeImage: { type: "boolean" },
    save: { type: "boolean" },
    confirm: { type: "array" },
  },
};
const catalog = Object.entries(fields).map(([name, properties]) => ({
  name: `preview_${name}`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { tabId: { type: "string" }, ...properties },
  },
})) as McpTool[];
const input = { action: { kind: "click", input: { locator: "aria-ref=e1", button: "right" } } };
const success = (): McpResult => ({
  content: [{ type: "text", text: "observed" }],
  structuredContent: { ok: true },
});

test("routine actions use text and workers request images for visual interactions", () => {
  assert.equal(prepareBrowserAction(catalog, input, true).observation.includeImage, false);
  assert.equal(prepareBrowserAction(catalog, { ...input, observation: { includeImage: true } }, true).observation.includeImage, true);
  const navigate = { action: { kind: "navigate", input: { url: "https://example.test" } } };
  assert.equal(prepareBrowserAction(catalog, navigate, true).observation.includeImage, false);
  const resize = { action: { kind: "resize", input: { mode: "fill" } } };
  assert.equal(prepareBrowserAction(catalog, resize, true).observation.includeImage, true);
  assert.equal(prepareBrowserAction(catalog, { ...resize, observation: { includeImage: false } }, true).observation.includeImage, false);
  const coordinate = { action: { kind: "click", input: { x: 30, y: 40 } } };
  assert.equal(prepareBrowserAction(catalog, coordinate, true).observation.includeImage, true);
});

function runner() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let resolutions = 0;
  let live = true;
  let routeLive = true;
  let backend = async (_name: string): Promise<McpResult> => success();
  const assertCurrent = () => {
    if (!live) throw Error("Invocation cancelled");
  };
  const pin = async () => {
    resolutions++;
    if (!routeLive) throw Error("Stale device or mismatched tab");
    return {
      tabId: "exact-tab",
      openPrivateSignIn: async () => assert.fail("Unexpected sign-in"),
      run: async (
        name: string,
        args: Record<string, unknown>,
        invoke: (name: string, args: Record<string, unknown>) => Promise<McpResult>,
      ) => {
        if (!routeLive) throw Error("Connection generation changed");
        return invoke(name, args);
      },
    };
  };
  const run = (args: Record<string, unknown> = input, worker = false) =>
    runBrowserAction(
      prepareBrowserAction(catalog, args, worker),
      pin,
      assertCurrent,
      async (name, args) => {
        calls.push({ name, args });
        return backend(name);
      },
    );
  return {
    run,
    calls,
    get resolutions() {
      return resolutions;
    },
    cancel() {
      live = false;
    },
    disconnect() {
      routeLive = false;
    },
    respond(fn: typeof backend) {
      backend = fn;
    },
  };
}

test("a worker can click, type and submit without requesting intermediate screenshots", async () => {
  const r = runner();
  for (const action of [
    input.action,
    { kind: "type", input: { locator: "aria-ref=e2", text: "Example" } },
    { kind: "press", input: { key: "Enter" } },
  ]) await r.run({ action }, true);
  assert.deepEqual(r.calls.map((call) => call.name), [
    "preview_click", "preview_snapshot", "preview_type", "preview_snapshot", "preview_press", "preview_snapshot",
  ]);
  assert.ok(r.calls.filter((call) => call.name === "preview_snapshot").every((call) =>
    call.args.includeImage === false && call.args.tabId === "exact-tab"));
});

test("a user-held tab returns control status without an extra recovery capture", async () => {
  const r = runner();
  r.respond(async () => { throw new BrowserHeldByUser("The user is using this tab."); });
  const result = await r.run();
  assert.deepEqual(r.calls.map((call) => call.name), ["preview_click"]);
  assert.equal(result.structuredContent?.guidance, "The user is using this tab.");
});

test("compound textual observations do not repeat the accessibility tree", async () => {
  const r = runner();
  const snapshot = { accessibilityTree: "unique-fixture-tree" };
  r.respond(async (operation) =>
    operation === "preview_snapshot"
      ? {
          structuredContent: snapshot,
          content: [{ type: "text", text: JSON.stringify(snapshot) }],
        }
      : success(),
  );
  const result = await r.run();
  const text =
    result.content
      ?.filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("") ?? "";
  assert.equal(text.split("unique-fixture-tree").length - 1, 1);
});

test("compound results keep one distinct omission warning inside 20000 text bytes", async () => {
  const r = runner();
  const warning =
    "Snapshot text was bounded. Omitted: visibleText kept 8 of 50 characters (80 bytes).";
  const tree = `[ref=t3-1-e1]\n${"y".repeat(30_000)}`;
  r.respond(async (operation) =>
    operation === "preview_snapshot"
      ? {
          structuredContent: {
            accessibilityTree: tree,
            visibleText: "😀".repeat(8_000),
            omitted: ["visibleText kept 8000 of 50000 characters (200000 bytes)"],
          },
          content: [
            { type: "text", text: JSON.stringify({ accessibilityTree: tree }) },
            { type: "text", text: warning },
          ],
        }
      : success(),
  );
  const result = await r.run();
  const blocks = result.content?.filter((block) => block.type === "text") ?? [];
  const text = blocks.map((block) => block.text).join("");
  assert.equal(text.split(warning).length - 1, 1);
  assert.equal(text.split("[ref=t3-1-e1]").length - 1, 1);
  assert.match(text, /visibleText kept 8000 of 50000 characters/);
  assert.match(text, /remaining accessibilityTree refs stay current/);
  assert.ok(Buffer.byteLength(text) <= 20_000, String(Buffer.byteLength(text)));
  for (const block of blocks) {
    const code = block.text!.charCodeAt(block.text!.length - 1);
    assert.ok(!(code >= 0xd800 && code <= 0xdbff), "clipped text ends on a surrogate");
  }
  const forwarded = runner();
  await forwarded.run({ ...input, observation: { confirm: ["IR"] } });
  assert.deepEqual(forwarded.calls.at(-1)?.args.confirm, ["IR"]);
});

test("compound catalog embeds exact supported action, wait and snapshot schemas", () => {
  const tool = browserActionTool(catalog)!;
  const schema = tool.inputSchema as any;
  assert.equal(
    schema.properties.wait,
    catalog.find((t) => t.name === "preview_wait_for")!.inputSchema,
  );
  assert.equal(
    schema.properties.observation,
    catalog.find((t) => t.name === "preview_snapshot")!.inputSchema,
  );
  for (const variant of schema.properties.action.oneOf)
    assert.equal(
      variant.properties.input,
      catalog.find((t) => t.name === `preview_${variant.properties.kind.const}`)!.inputSchema,
    );
  assert.equal(schema.properties.action.oneOf.length, 8);
  assert.equal(browserActionTool(catalog.filter((t) => t.name !== "preview_snapshot")), undefined);
  assert.ok(totBrowserTools(catalog).some((t) => t.name === "tot_browser_act"));
  for (const kind of ["evaluate", "open", "close", "replay"])
    assert.throws(
      () => prepareBrowserAction(catalog, { action: { kind, input: {} } }),
      /supported/,
    );
});

test("a responsive check resizes once and returns CSS measurements in the same tool response", async () => {
  const r = runner();
  const layoutViewport = { widthCssPx: 390, heightCssPx: 844, horizontalOverflowCssPx: 26 };
  r.respond(async (operation) => operation === "preview_snapshot"
    ? { structuredContent: { layoutViewport, accessibilityTree: null }, content: [] }
    : success());
  const result = await r.run({
    tabId: "exact-tab",
    action: { kind: "resize", input: { mode: "freeform", width: 390, height: 844 } },
    observation: { includeImage: false },
  });
  assert.deepEqual(r.calls.map(({ name, args }) => [name, args.tabId]), [
    ["preview_resize", "exact-tab"], ["preview_snapshot", "exact-tab"],
  ]);
  assert.equal(r.resolutions, 1);
  assert.equal(result.isError, false);
  assert.match(result.content?.at(-1)?.text ?? "", /"horizontalOverflowCssPx":26/);
});

test("one model tool call resolves once and executes exactly one grounded action plus text observation", async (t) => {
  const r = runner();
  const result = await r.run({ ...input, tabId: "exact-tab" });
  assert.equal(result.isError, false);
  assert.equal(r.resolutions, 1);
  assert.deepEqual(r.calls, [
    {
      name: "preview_click",
      args: { locator: "aria-ref=e1", button: "right", tabId: "exact-tab" },
    },
    { name: "preview_snapshot", args: { includeImage: false, tabId: "exact-tab" } },
  ]);
  t.diagnostic(
    "Mock: 1 tool/model continuation boundary instead of 2; 1 target resolution; 2 backend operations. Real Mac/end-to-end latency unmeasured.",
  );
});

test("navigation readiness defaults to domContentLoaded and preserves explicit choices; wait is semantic and bounded", async () => {
  for (const readiness of [undefined, "load", "none", "domContentLoaded"]) {
    const r = runner();
    await r.run({
      action: {
        kind: "navigate",
        input: { url: "https://example.test", ...(readiness ? { readiness } : {}) },
      },
      wait: { text: "Ready" },
    });
    assert.equal(r.calls[0]!.args.readiness, readiness ?? "domContentLoaded");
    assert.deepEqual(r.calls[1], {
      name: "preview_wait_for",
      args: { text: "Ready", timeoutMs: 5000, tabId: "exact-tab" },
    });
    assert.equal(r.resolutions, 1);
  }
  assert.equal(
    prepareBrowserAction(catalog, { ...input, wait: { locator: "aria-ref=e2", timeoutMs: 100 } })
      .wait!.timeoutMs,
    100,
  );
  for (const wait of [
    {},
    { text: "Ready", timeoutMs: 30001 },
    { text: "Ready", timeoutMs: 0 },
    { locator: "x", selector: "x" },
    { script: "true" },
  ])
    assert.throws(() => prepareBrowserAction(catalog, { ...input, wait }));
});

test("conflicting nested targets and unsupported fields fail before action", () => {
  for (const args of [
    { ...input, tabId: "one", observation: { tabId: "two" } },
    { ...input, tabId: "one", wait: { text: "Ready", tabId: "two" } },
    { ...input, action: { kind: "click", input: { tabId: "two" } }, tabId: "one" },
    { ...input, observation: { script: "true" } },
  ])
    assert.throws(() => prepareBrowserAction(catalog, args));
});

test("action success survives failed wait or observation, without replay", async () => {
  for (const failure of ["preview_wait_for", "preview_snapshot"]) {
    const r = runner();
    r.respond(async (name) =>
      name === failure
        ? { isError: true, content: [{ type: "text", text: "Timeout" }] }
        : success(),
    );
    const result = await r.run({ ...input, wait: { text: "Ready" } });
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as any).action.status, "success");
    assert.match((result.structuredContent as any).guidance, /Do not replay/);
    assert.equal(r.calls.filter((c) => c.name === "preview_click").length, 1);
    if (failure === "preview_wait_for") {
      assert.equal(r.calls.length, 3);
      assert.equal((result.structuredContent as any).wait.status, "failed");
      assert.equal((result.structuredContent as any).observation.status, "success");
      assert.equal(r.calls.at(-1)?.args.includeImage, true);
    }
  }
});

test("rejected action has unknown outcome and never implies timeout cancellation", async () => {
  const r = runner();
  r.respond(async () => {
    throw Error("Timeout");
  });
  const result = await r.run();
  assert.equal((result.structuredContent as any).action.status, "unknown");
  assert.match((result.structuredContent as any).guidance, /does not prove cancellation/);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls.at(-1)?.name, "preview_snapshot");
  assert.equal(result.isError, true);
});

test("failed action is inspected, while stale routing or inactive authority prevents later operations", async () => {
  const failed = runner();
  failed.respond(async () => ({ isError: true, content: [] }));
  await failed.run();
  assert.equal(failed.calls.length, 2);
  assert.equal(failed.calls.at(-1)?.name, "preview_snapshot");
  for (const before of [true, false]) {
    for (const change of ["cancel", "disconnect"] as const) {
      const r = runner();
      if (before) r[change]();
      else
        r.respond(async () => {
          r[change]();
          return success();
        });
      const result = await r.run();
      assert.equal(r.calls.length, before ? 0 : 1);
      assert.equal(
        (result.structuredContent as any).action.status,
        before ? "not_started" : "success",
      );
    }
  }
});

test("a blocked click returns a dialog image without replay or hiding the failed action", async () => {
  for (const includeImage of [undefined, false]) {
    const r = runner();
    r.respond(async (name) =>
      name === "preview_click"
        ? { isError: true, content: [{ type: "text", text: "Dialog intercepts pointer events" }] }
        : {
            structuredContent: {
              accessibilityTree: "dialog: Confirm lineup",
              visibleText: "Cancel",
            },
            content: [{ type: "image", data: "modal-image", mimeType: "image/png" }],
          },
    );
    const result = await r.run({
      ...input,
      ...(includeImage === undefined ? {} : { observation: { includeImage } }),
    });
    const steps = result.structuredContent as any;
    assert.equal(result.isError, true);
    assert.equal(steps.action.status, "failed");
    assert.equal(steps.observation.status, "success");
    assert.match(steps.observation.result.structuredContent.accessibilityTree, /dialog/);
    assert.match(steps.guidance, /before deciding whether to retry/);
    assert.equal(r.calls.filter((call) => call.name === "preview_click").length, 1);
    assert.equal(r.resolutions, 1);
    assert.equal(
      result.content?.filter((block) => block.type === "image").length,
      includeImage === false ? 0 : 1,
    );
  }
});

test("an image review opens the visible media and distinguishes a missing image from a successful click", async () => {
  for (const captured of [true, false]) {
    const r = runner();
    const image = { type: "image" as const, data: "full-size-fixture", mimeType: "image/png" };
    r.respond(async (operation) => operation === "preview_snapshot"
      ? { structuredContent: { accessibilityTree: "dialog Photo viewer" }, content: captured ? [image] : [] }
      : success());
    const result = await r.run({
      tabId: "exact-tab",
      action: { kind: "click", input: { locator: "aria-ref=photo" } },
      wait: { locator: "role=dialog" },
      observation: { includeImage: true },
    });
    assert.deepEqual(r.calls, [
      { name: "preview_click", args: { locator: "aria-ref=photo", tabId: "exact-tab" } },
      { name: "preview_wait_for", args: { locator: "role=dialog", timeoutMs: 5000, tabId: "exact-tab" } },
      { name: "preview_snapshot", args: { includeImage: true, tabId: "exact-tab" } },
    ]);
    assert.equal(result.isError, !captured);
    const steps = result.structuredContent as { action: { status: string }; observation: { error?: string } };
    assert.equal(steps.action.status, "success");
    assert.deepEqual(result.content?.filter((block) => block.type === "image"), captured ? [image] : []);
    if (!captured) assert.match(steps.observation.error ?? "", /returned text without an image/);
  }
});

test("an uncertain click can be inspected without falsely reporting success", async () => {
  const r = runner();
  r.respond(async (name) => {
    if (name === "preview_click") throw new Error("Timeout");
    return { structuredContent: { accessibilityTree: "dialog: Submitted" } };
  });
  const result = await r.run();
  const steps = result.structuredContent as any;
  assert.equal(result.isError, true);
  assert.equal(steps.action.status, "unknown");
  assert.equal(steps.observation.status, "success");
  assert.match(steps.guidance, /does not prove cancellation/);
  assert.deepEqual(
    r.calls.map((call) => call.name),
    ["preview_click", "preview_snapshot"],
  );
});

test("failed actions cannot inspect after cancellation or disconnection", async () => {
  for (const change of ["cancel", "disconnect"] as const) {
    const r = runner();
    r.respond(async () => {
      r[change]();
      throw new Error("Timeout");
    });
    const result = await r.run();
    assert.equal(result.isError, true);
    assert.deepEqual(
      r.calls.map((call) => call.name),
      ["preview_click"],
    );
  }
});

test("images are returned once only on explicit opt-in", async () => {
  for (const includeImage of [false, true]) {
    const r = runner();
    r.respond(async () => ({
      content: [{ type: "image", data: "fixture", mimeType: "image/png" }],
    }));
    const result = await r.run({ ...input, observation: { includeImage } });
    assert.equal(result.content!.filter((b) => b.type === "image").length, includeImage ? 1 : 0);
    assert.ok(!JSON.stringify(result.structuredContent).includes('"data":"fixture"'));
  }
});

function gateway(t: test.TestContext) {
  const { coordinator: chat, store, directory } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    id: "session",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "native",
    threadId: "thread",
    projectId: "scratch",
    state: "running",
    activeInputId: "input",
    activeRunId: "run",
    createdAt: "2026-10-24",
    updatedAt: "2026-10-24",
    selection: {
      providerId: "fixture-provider",
      providerTitle: "Fixture",
      modelId: "model",
      modelTitle: "Model",
    },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", "session");
  store.set("chat-session:session", session);
  store.put("work", {
    id: "input",
    project_id: "__workspace__",
    coordinator_id: "tot-t3:session",
    request: "Browse",
    prompt: "",
    status: "running",
    thread_id: "thread",
    run_id: "run",
    message_id: "input",
    created_at: "2026-10-24",
    updated_at: "2026-10-24",
  });
  store.set("work-source:input", {
    backend: "tot-t3",
    sessionId: "session",
    epoch: "epoch",
    environmentId: "native",
    threadId: "thread",
    runId: "run",
    messageId: "input",
  });
  store.set("provider-input:input", {
    id: "input",
    workId: "input",
    backend: "tot-t3",
    sessionId: "session",
    messageId: "input",
    phase: "accepted",
    kind: "user",
    runId: "run",
    createdAt: "2026-10-24",
  });
  store.set("work-client:input", { clientId: "web-client", nativePreview: false });
  store.set("desktop-browser-thread:thread", { binding: "host", clientId: null });
  chat.synchronized = true;
  t.mock.method(chat, "recover", () => {});
  const projection = nativeProjection({
    runs: [
      nativeRun("run", "thread", "running", {
        userMessageId: "input",
        providerThreadId: "provider",
      }),
    ],
    providerThreads: [
      {
        id: "provider",
        providerInstanceId: "fixture-provider",
        providerSessionId: "provider-session",
      } as ChatProjection["providerThreads"][number],
    ],
  });
  const projections = new Map([["thread", projection]]);
  let reads = 0;
  t.mock.method(chat.rpc, "request", async (_tag: any, args: any) => {
    reads++;
    return projections.get((args as { threadId: string }).threadId)!;
  });
  const secretFile = join(directory, "secret");
  writeFileSync(secretFile, "fixture-signing-key");
  let generation = 1;
  t.mock.method(chat.rpc, "runtime", () => ({ environmentId: "native", secretFile, generation }));
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  let afterAction = () => {};
  const client = {
    rpc: async (method: string, args: any) => {
      if (method === "tools/list") return { tools: catalog };
      calls.push(args);
      if (args.name === "preview_click") afterAction();
      return success();
    },
  };
  t.mock.method(chat.nativeMcp, "client", () => client);
  t.mock.method(chat.workerMcp, "tools", async () => []);
  let pins = 0;
  chat.nativeMcp.browsers = {
    pin: async (_client: unknown, _thread: string, tab: unknown) => {
      pins++;
      return {
        tabId: tab ?? "exact-tab",
        run: (name: string, args: Record<string, unknown>, invoke: Function) => invoke(name, args),
      };
    },
  } as any;
  const invoke = async (
    name = "tot_browser_act",
    args: Record<string, unknown> = input,
    overrides = {},
  ) => {
    const encoded = Buffer.from(
      JSON.stringify({
        environmentId: "native",
        threadId: "thread",
        providerInstanceId: "fixture-provider",
        runtimeProviderSessionId: "provider-session",
        nativeAuthorizationHeader: "fixture",
        ...overrides,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", "fixture-signing-key")
      .update(encoded)
      .digest("base64url");
    let response: any;
    await chat.handleMcp(
      { method: "POST", headers: { authorization: `Bearer ${encoded}.${signature}` } } as any,
      {
        writeHead() {},
        end(text: string) {
          response = JSON.parse(text);
        },
      } as any,
      { id: 1, method: name ? "tools/call" : "tools/list", params: { name, arguments: args } },
    );
    return response.result;
  };
  return {
    invoke,
    chat,
    store,
    session,
    projection,
    projections,
    calls,
    after(fn: () => void) {
      afterAction = fn;
    },
    replaceRuntime() {
      generation++;
    },
    get reads() {
      return reads;
    },
    get pins() {
      return pins;
    },
  };
}

test("signed gateway reuses one projection only inside each invocation", async (t) => {
  const f = gateway(t);
  assert.equal((await f.invoke()).isError, false);
  assert.equal(f.reads, 1);
  assert.equal(f.pins, 1);
  assert.equal(f.calls.length, 2);
  assert.equal((await f.invoke()).isError, false);
  assert.equal(f.reads, 2, "a new invocation must read its own projection");
  f.projection.runs[0]!.status = "cancelled";
  assert.equal((await f.invoke()).isError, true);
  assert.equal(f.calls.length, 4);
  t.diagnostic(
    "Mock signed gateway: projection reads 2→1 per call; compound backend operations=2, target resolutions=1.",
  );
});

test("parent cancellation and runtime/session generation changes stop compound observation", async (t) => {
  for (const change of ["stop", "runtime", "epoch", "terminal"] as const) {
    const f = gateway(t);
    f.after(() => {
      if (change === "stop") f.store.set("stop:input", true);
      if (change === "runtime") f.replaceRuntime();
      if (change === "epoch")
        f.store.set("chat-session:session", { ...f.session, epoch: "replacement" });
      if (change === "terminal") f.store.set("chat-run:session:run", { status: "completed" });
    });
    const result = await f.invoke();
    assert.equal(result.structuredContent.action.status, "success", change);
    assert.equal(result.isError, true, change);
    assert.equal(f.calls.length, 1, change);
  }
});

function browserChild(f: ReturnType<typeof gateway>) {
  const claims = { threadId: "child", runtimeProviderSessionId: "child-provider-session" };
  const child = nativeProjection({
    thread: nativeThread(claims.threadId, {
      lineage: {
        parentThreadId: "thread",
        relationshipToParent: "subagent",
        rootThreadId: "thread",
      },
    }),
    runs: [nativeRun("child-run", claims.threadId, "running", { providerThreadId: "child-provider" })],
    providerThreads: [nativeProviderThread("child-provider", {
      appThreadId: claims.threadId,
      providerSessionId: claims.runtimeProviderSessionId,
    })],
  });
  f.projections.set(claims.threadId, child);
  return { child, claims };
}

test("a child routes browser actions by its own accepted request, not the parent's current device", async (t) => {
  const f = gateway(t);
  const seen: unknown[] = [];
  f.chat.nativeMcp.browsers = {
    pin: async (client: unknown) => {
      seen.push(client);
      return {
        tabId: "exact-tab",
        run: (_name: string, args: Record<string, unknown>, invoke: Function) =>
          invoke("preview_snapshot", args),
      };
    },
  } as any;
  const { claims } = browserChild(f);
  const act = () => f.invoke("tot_browser_act", input, claims);
  f.store.set("desktop-browser-thread:child", { binding: "unresolved" });
  f.store.set("desktop-browser-thread:thread", { binding: "device", clientId: "parent-device" });
  assert.match((await act()).content[0].text, /browser is unresolved/);
  assert.deepEqual(seen, []);

  const receipt = {
    taskId: "only",
    childThreadId: "child",
    threadId: "thread",
    environmentId: "native",
    accepted: true,
    sourceWorkId: "mac-work",
  };
  f.store.set("chat-child-receipt:only", receipt);
  f.store.set("work-client:mac-work", { browserClientId: "mac-device" });
  assert.equal((await act()).isError, false);
  f.store.set("desktop-browser-thread:thread", { binding: "host", clientId: null });
  assert.equal((await act()).isError, false);
  assert.deepEqual(seen, ["mac-device", "mac-device"]);
  f.store.delete("chat-child-receipt:only");
  f.store.set("desktop-browser-thread:child", { clientId: null });
  assert.equal((await act()).isError, false);
  assert.equal(seen.at(-1), null);
  assert.deepEqual(f.store.get("desktop-browser-thread:child"), { clientId: null });
  f.store.delete("desktop-browser-thread:child");
  f.store.set("chat-child-receipt:only", receipt);
  f.store.set("work-client:mac-work", { clientId: "browserless:phone", nativePreview: false });
  Object.assign(f.chat.nativeMcp.browsers!, {
    backgroundClientId: (hostOnly: boolean) => {
      assert.equal(hostOnly, true);
      return "hosting-device";
    },
  });
  assert.equal((await act()).isError, false);
  assert.equal(seen.at(-1), "hosting-device");
  f.store.set("work-client:mac-work", { browserClientId: "disconnected:mac" });
  assert.match((await act()).content[0].text, /browser is unresolved/);
  assert.equal(seen.length, 4);
  // A saved browser that is offline or no longer registered falls back to the hosting browser.
  f.store.set("work-client:mac-work", { browserClientId: "mac-device" });
  Object.assign(f.chat.nativeMcp.browsers!, { available: (id: string) => id !== "mac-device" });
  assert.equal((await act()).isError, false);
  assert.equal(seen.at(-1), "hosting-device");
});

test("children receive compound tool but must validate ancestry and provider on every invocation", async (t) => {
  const f = gateway(t);
  const { child, claims } = browserChild(f);
  f.store.set("desktop-browser-thread:child", { binding: "host", clientId: null });
  assert.ok(
    (await f.invoke("", {}, claims)).tools.some((tool: McpTool) => tool.name === "tot_browser_act"),
  );
  const before = f.reads;
  assert.equal((await f.invoke("tot_browser_act", input, claims)).isError, false);
  assert.equal(
    f.reads - before,
    2,
    "one child projection and one ancestry read, no duplicate scope lookup",
  );
  const wrongProvider = await f.invoke("tot_browser_act", input, { threadId: claims.threadId });
  assert.match(wrongProvider.content[0].text, /child provider session is no longer active/);
  child.runs[0]!.status = "cancelled";
  assert.equal((await f.invoke("tot_browser_act", input, claims)).isError, true);
  child.runs[0]!.status = "running";
  child.thread.lineage.relationshipToParent = "fork";
  assert.equal((await f.invoke("tot_browser_act", input, claims)).isError, true);
  assert.equal(f.calls.length, 2);
});

test("child cancellation observed during an action prevents its snapshot", async (t) => {
  const f = gateway(t);
  const { child, claims } = browserChild(f);
  f.store.set("desktop-browser-thread:child", { binding: "host", clientId: null });
  f.after(() =>
    f.chat.nativeMcp.observeChildState({
      childThreadId: "child",
      id: "child-task",
      runId: child.runs[0]!.id,
      status: "cancelled",
    } as any),
  );
  const result = await f.invoke("tot_browser_act", input, claims);
  assert.equal(result.structuredContent.action.status, "success");
  assert.equal(result.isError, true);
  assert.equal(f.calls.length, 1);
});

test("opt-in performance records metadata only", async (t) => {
  const previous = process.env.TOT_BROWSER_PERFORMANCE;
  t.after(() => {
    if (previous === undefined) delete process.env.TOT_BROWSER_PERFORMANCE;
    else process.env.TOT_BROWSER_PERFORMANCE = previous;
  });
  const logs: string[] = [];
  t.mock.method(console, "info", (line: string) => logs.push(line));
  delete process.env.TOT_BROWSER_PERFORMANCE;
  await browserTiming("action", async () => ({ url: "secret", text: "private" }));
  assert.equal(logs.length, 0);
  process.env.TOT_BROWSER_PERFORMANCE = "1";
  await runner().run();
  assert.equal(logs.length, 3);
  for (const log of logs)
    assert.deepEqual(Object.keys(JSON.parse(log)).sort(), [
      "durationMs",
      "metric",
      "outcome",
      "phase",
    ]);
});
