import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Exercise Tot's backend source without installing upstream dependencies or launching a browser.
// CDP/Playwright and the Effect service boundary are controlled doubles; the capture,
// masking, ref lifecycle, pointer reporter, action recorder and MCP formatter are real code.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backend = path.join(root, "backend");
mkdirSync(path.join(root, "out"), { recursive: true });
const staging = mkdtempSync(path.join(root, "out/browser-capture-test-"));
execFileSync("git", ["check-ignore", staging], { cwd: root });
const source = (name: string) => readFileSync(path.join(backend, name), "utf8");
const pageSource = source("apps/server/src/preview/ServerBrowserPage.ts");
const browserSource = source("apps/server/src/preview/ServerBrowser.ts");
const handlerSource = source("apps/server/src/mcp/toolkits/preview/handlers.ts");
const httpSource = source("apps/server/src/mcp/McpHttpServer.ts");
const contractSource = source("packages/contracts/src/previewAutomation.ts");
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, start);
  const to = text.indexOf(end, from + start.length);
  assert.notEqual(to, -1, end);
  return text.slice(from, to);
};
const compile = (text: string, names: string, bindings: Record<string, unknown> = {}) => {
  const js = stripTypeScriptTypes(text, { mode: "strip" })
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*/gm, "")
    .replace(/\bexport\s+/g, "");
  return new Function(...Object.keys(bindings), `${js}\nreturn { ${names} };`)(
    ...Object.values(bindings),
  );
};
const { BrowserControlInterrupted, SessionControl } = compile(
  source("apps/server/src/preview/SessionControl.ts"),
  "BrowserControlInterrupted, SessionControl",
);
const pageApi = compile(pageSource, "snapshot, click, invalidateRefs, toOperationError", {
  NodeCrypto: crypto,
  constVoid: () => {},
  BrowserControlInterrupted,
  // Only used by the unrelated upload/evaluate implementations in this module.
  PROVIDER_SEND_TURN_MAX_FILE_BYTES: 10_000_000,
});
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
function fixture(options: { rotatingPassword?: boolean; imageError?: Error } = {}) {
  const calls: Array<{ method: string; input?: any }> = [];
  const phases: string[] = [];
  let reads = 0;
  let clicks = 0;
  const locator = {
    scrollIntoViewIfNeeded: async () => {},
    boundingBox: async () => ({ x: 0, y: 0, width: 10, height: 10 }),
    click: async () => {
      clicks++;
    },
  };
  const page = {
    on: () => {},
    once: () => {},
    off: () => {},
    viewportSize: () => ({ width: 1920, height: 1080 }),
    mainFrame: () => page,
    frames: () => [page],
    evaluate: async () => {
      phases.push("page");
      return {
        url: "https://private.test/",
        title: "private title",
        loading: false,
        visibleText: "password: secret-value",
        interactiveElements: [],
      };
    },
    ariaSnapshot: async () => {
      phases.push("tree");
      return '- textbox "Password secret-value" [ref=e1]: secret-value\n- button "Go" [ref=e2]';
    },
    locator: (selector: string) => {
      assert.ok(/^aria-ref=e[12]$/.test(selector));
      return locator;
    },
  };
  const cdp = {
    send: async (method: string, input?: any) => {
      calls.push({ method, input });
      switch (method) {
        case "Page.getFrameTree":
          return { frameTree: { frame: { id: "main" } } };
        case "Page.createIsolatedWorld":
          assert.equal(input.worldName, "t3-preview");
          return { executionContextId: 1 };
        case "Runtime.evaluate":
          assert.equal(input.contextId, 1);
          assert.match(input.expression, /element.type !== "password"/);
          assert.match(input.expression, /-webkit-text-security/);
          phases.push("passwords");
          return {
            result: { value: [options.rotatingPassword ? `secret-${++reads}` : "secret-value"] },
          };
        case "Page.getLayoutMetrics":
          return { cssVisualViewport: { pageX: 0, pageY: 0 } };
        case "Page.captureScreenshot":
          assert.equal(input.format, "png");
          if (options.imageError) throw options.imageError;
          return { data: png.toString("base64") };
        default:
          throw new Error(`Unexpected CDP method ${method}`);
      }
    },
  };
  const actionTimeline = [
    {
      id: "a",
      action: "click",
      status: "failed",
      error: "action failed",
      startedAt: "2026-10-24T00:00:00Z",
    },
  ];
  const input = {
    page,
    cdp,
    renderScale: 2,
    consoleEntries: [{ text: "console" }],
    networkEntries: [{ failed: true }],
    actionTimeline,
  };
  return { input, calls, phases, clicks: () => clicks };
}

// Tiny iterable task interpreter for the existing Effect generator boundary. It preserves
// failures and awaits yielded promises; it does not mock the logic inside the generators.
function* task(value: unknown): Generator<any, any, any> {
  return yield value;
}
async function run(generator: Generator<any, any, any>): Promise<any> {
  let step = generator.next();
  while (!step.done) {
    try {
      step = generator.next(await step.value);
    } catch (error) {
      step = generator.throw(error);
    }
  }
  return step.value;
}
const Effect = { fn: () => (fn: any) => fn, fail: (error: Error) => task(Promise.reject(error)) };
const snapshotHandlerText = between(
  handlerSource,
  "  preview_snapshot: McpToolAccess.readsAsCaller(",
  "\n  preview_click:",
)
  .trim()
  .replace(/^preview_snapshot: /, "const snapshotHandler = ")
  .replace(/,$/, ";");
const { snapshotHandler } = compile(snapshotHandlerText, "snapshotHandler", {
  McpToolAccess: { readsAsCaller: (fn: any) => fn },
  invokeTargeted: (operation: string, input: any) => ({ operation, input }),
});
const formatterText = between(
  httpSource,
  "              const snapshot = encodedResult as SnapshotMetadata",
  "\n            }),",
);
const savedPaths: string[] = [];
const { format } = compile(
  `const format = function* (encodedResult: any, payload: any) { ${formatterText} };`,
  "format",
  {
    Effect,
    Buffer,
    PreviewCaptureMissingError: class extends Error {
      constructor() {
        super("The browser did not return the requested PNG capture.");
      }
    },
    MAX_SNAPSHOT_IDENTIFIER_CHARS: 2048,
    cutText: (s: string, n: number) => s.slice(0, n),
    encodeJsonText: JSON.stringify,
    boundSnapshotMetadata: (value: unknown) => ({
      value,
      text: JSON.stringify(value),
      omitted: [],
    }),
    McpSchema: {
      CallToolResult: class {
        constructor(value: any) {
          Object.assign(this, value);
        }
      },
    },
    saveScreenshot: (_url: string, bytes: Uint8Array) => {
      const file = path.join(staging, `saved-${savedPaths.length}.png`);
      writeFileSync(file, bytes);
      savedPaths.push(file);
      return task(file);
    },
  },
);

test("patch applies to the checksum-verified pin after 0017/0018; contract permits absent PNG data", () => {
  assert.match(
    between(
      contractSource,
      "export const PreviewAutomationSnapshot =",
      "export type PreviewAutomationSnapshot =",
    ),
    /data: Schema.optional\(Schema.String\)/,
  );
  assert.match(contractSource, /captureImage: Schema.optional\(Schema.Boolean\)/);
});

test("default and explicit text-only MCP snapshots perform zero screenshot work, retain masking, refs, dimensions and diagnostics", async () => {
  for (const payload of [
    undefined,
    {},
    { includeImage: false },
    { includeImage: false, save: false },
  ]) {
    const request = snapshotHandler(payload);
    assert.equal(request.operation, "snapshot");
    assert.equal(request.input.captureImage, false);
    const f = fixture();
    const result = await pageApi.snapshot({ ...f.input, ...request.input });
    assert.equal(
      f.calls.filter((call) => /captureScreenshot|getLayoutMetrics/.test(call.method)).length,
      0,
    );
    assert.equal(Object.hasOwn(result.screenshot, "data"), false);
    assert.deepEqual(result.screenshot, { mimeType: "image/png", width: 1280, height: 720 });
    assert.equal(result.visibleText, "password: ••••••••");
    assert.doesNotMatch(result.accessibilityTree, /secret-value/);
    assert.deepEqual(f.phases, ["passwords", "page", "tree", "passwords"]);
    assert.deepEqual(result.actionTimeline, f.input.actionTimeline);
    assert.deepEqual(result.consoleEntries, f.input.consoleEntries);
    assert.deepEqual(result.networkEntries, f.input.networkEntries);
    const ref = result.accessibilityTree.match(/\[ref=([^\]]+)\]/)[1];
    await pageApi.click(f.input.page, { locator: `aria-ref=${ref}` });
    assert.equal(f.clicks(), 1);
    pageApi.invalidateRefs(f.input.page);
    await assert.rejects(pageApi.click(f.input.page, { locator: `aria-ref=${ref}` }), /stale/);
    const formatted = await run(format(result, payload));
    assert.equal(formatted.isError, false);
    assert.equal(
      formatted.content.some((item: any) => item.type === "image"),
      false,
    );
    assert.equal(JSON.stringify(formatted).includes(png.toString("base64")), false);
  }
});

test("legacy capture default and explicit image/save paths capture and retain exact PNG bytes", async () => {
  const legacy = fixture();
  const legacyResult = await pageApi.snapshot(legacy.input);
  assert.equal(legacyResult.screenshot.data, png.toString("base64"));
  assert.equal(legacy.calls.filter((call) => call.method === "Page.captureScreenshot").length, 1);
  for (const payload of [
    { includeImage: true },
    { save: true },
    { save: true, includeImage: false },
    { save: true, includeImage: true },
  ]) {
    const request = snapshotHandler(payload);
    assert.equal(request.input.captureImage, true);
    const f = fixture();
    const snapshot = await pageApi.snapshot({ ...f.input, ...request.input });
    assert.equal(f.calls.filter((call) => call.method === "Page.captureScreenshot").length, 1);
    assert.equal(f.calls.filter((call) => call.method === "Page.getLayoutMetrics").length, 1);
    assert.equal(snapshot.screenshot.data, png.toString("base64"));
    assert.doesNotMatch(snapshot.accessibilityTree, /secret-value/);
    const result = await run(format(snapshot, payload));
    const images = result.content.filter((item: any) => item.type === "image");
    assert.equal(images.length, payload.includeImage ? 1 : 0);
    if (images.length) assert.deepEqual(Buffer.from(images[0].data), png);
    if (payload.save) assert.deepEqual(readFileSync(result.structuredContent.screenshotPath), png);
  }
});

test("capture and formatting fail closed on unstable passwords, screenshot errors or missing requested PNG", async () => {
  const unstable = fixture({ rotatingPassword: true });
  await assert.rejects(
    pageApi.snapshot({ ...unstable.input, captureImage: false }),
    /page changed/,
  );
  assert.equal(unstable.calls.filter((call) => call.method === "Page.captureScreenshot").length, 0);
  assert.equal(unstable.phases.filter((phase) => phase === "passwords").length, 4);
  const failure = new Error("capture failed");
  const imageFailure = fixture({ imageError: failure });
  await assert.rejects(
    pageApi.snapshot({ ...imageFailure.input, captureImage: true }),
    (error) => error === failure,
  );
  const text = await pageApi.snapshot({ ...fixture().input, captureImage: false });
  for (const payload of [{ includeImage: true }, { save: true }]) {
    await assert.rejects(run(format(text, payload)), /requested PNG/);
  }
});

test("timings contain only phase names, elapsed milliseconds and image counts/bytes; observer failure cannot fail capture", async () => {
  for (const captureImage of [false, true]) {
    const timings: any[] = [];
    await pageApi.snapshot({
      ...fixture().input,
      captureImage,
      onCaptureTiming: (event: any) => timings.push(event),
    });
    const phases = [
      "readers",
      "passwordsBefore",
      "page",
      "screenshot",
      "accessibility",
      "passwordsAfter",
      "total",
    ];
    for (const event of timings) {
      assert.deepEqual(Object.keys(event).sort(), [
        "elapsedMs",
        "imageBytes",
        "phase",
        "screenshotCount",
      ]);
      assert.ok(phases.includes(event.phase));
      for (const field of ["elapsedMs", "imageBytes", "screenshotCount"])
        assert.ok(Number.isFinite(event[field]) && event[field] >= 0);
    }
    assert.equal(
      timings.reduce((n, event) => n + event.screenshotCount, 0),
      captureImage ? 1 : 0,
    );
    assert.equal(
      timings.reduce((n, event) => n + event.imageBytes, 0),
      captureImage ? png.length : 0,
    );
    await pageApi.snapshot({
      ...fixture().input,
      captureImage,
      onCaptureTiming: () => {
        throw new Error("logger failure");
      },
    });
  }
});

test("text-only server snapshots skip stream pause/resume; image defaults retain it", async () => {
  const snapshotCase = between(
    browserSource,
    '      case "snapshot": {',
    '\n      case "click":',
  ).replace('      case "snapshot": {', "const perform = async (input: any) => {");
  let paused = 0;
  const captures: any[] = [];
  const { perform } = compile(snapshotCase, "perform", {
    tab: {},
    RENDER_SCALE: 2,
    captureTimingEnabled: false,
    ServerBrowserPage: {
      snapshot: async (input: any) => {
        captures.push(input);
        return input;
      },
    },
    withScreencastsPaused: async (_tab: unknown, capture: () => Promise<unknown>) => {
      paused++;
      return capture();
    },
  });
  await perform({ captureImage: false });
  assert.equal(paused, 0);
  await perform({});
  await perform({ captureImage: true });
  assert.equal(paused, 2);
  assert.deepEqual(
    captures.map((capture) => capture.captureImage),
    [false, true, true],
  );
});

test("pointer reports skip unseen tabs; the desktop browser, visible streams and recordings show the cursor", async () => {
  const delays: number[] = [];
  const frames: any[] = [];
  const desktop: any[] = [];
  const { pointerFor } = compile(
    between(browserSource, "  let pointerSequence = 0;", "\n  const recordAction ="),
    "pointerFor",
    {
      AGENT_CURSOR_MOVE_MS: 160,
      AGENT_CURSOR_CLICK_LEAD_MS: 40,
      constVoid: () => {},
      sleepUntil: async (deadline: number) => {
        delays.push(deadline);
      },
      desktopChannel: { pointer: (target: any, event: any) => ({ target, event }) },
      runFork: (effect: any) => desktop.push(effect),
    },
  );
  await pointerFor({ viewers: new Set() })({ x: 1, y: 2 }, "click");
  assert.deepEqual(delays, []);
  await pointerFor({ viewers: new Set(), desktop: {}, threadId: "thread", tabId: "tab" })(
    { x: 1, y: 2 },
    "click",
  );
  assert.equal(delays.length, 2);
  assert.deepEqual(desktop, [
    { target: { threadId: "thread", tabId: "tab" }, event: { phase: "move", x: 1, y: 2 } },
    { target: { threadId: "thread", tabId: "tab" }, event: { phase: "click", x: 1, y: 2 } },
  ]);
  await pointerFor({ viewers: new Set([{ push: (event: any) => frames.push(event) }]) })(
    { x: 1, y: 2 },
    "click",
  );
  assert.equal(delays.length, 4);
  assert.deepEqual(
    frames.map((frame) => frame.phase),
    ["move", "click"],
  );
  const recording: any[] = [];
  await pointerFor({
    viewers: new Set(),
    recording: { encoder: { evaluate: async (_fn: any, args: any) => recording.push(args) } },
  })({ x: 1, y: 2 }, "move");
  assert.equal(delays.length, 5);
  assert.deepEqual(recording, [[1, 2, false]]);
});

test("action completion makes one broker call, keeps errors, and uses only returned icon metadata", async () => {
  const calls: any[] = [];
  const failure = new Error("actual action failed");
  let result: any = { selected: ["value"] };
  let fail = false;
  const broker = {
    invoke: (input: any) => {
      calls.push(input);
      assert.notEqual(input.operation, "status", "action must not issue a favicon status call");
      return task(fail ? Promise.reject(failure) : result);
    },
  };
  const call = async (operation: string) => {
    const api = compile(
      between(
        handlerSource,
        'const invoke = Effect.fn("PreviewToolkit.invoke")',
        "\nconst invokeTargeted",
      ),
      "invoke",
      {
        Effect,
        McpInvocationContext: { requireThreadMcpCapability: () => task({}) },
        PreviewAutomationBroker: { PreviewAutomationBroker: task(broker) },
      },
    );
    return run(api.invoke(operation, {}, 123, "tab"));
  };
  assert.deepEqual(await call("select"), { result });
  assert.equal(calls.length, 1);
  fail = true;
  await assert.rejects(call("click"), (error) => error === failure);
  assert.equal(calls.length, 2);
  fail = false;
  result = { url: "https://example.test/" };
  assert.deepEqual((await call("dialog")).toolIcon, { _tag: "website", pageUrl: result.url });
  assert.equal((await call("evaluate")).toolIcon, undefined);
});

test("failed actions retain history and reject; serialized work and human takeover remain enforced", async () => {
  const { recordAction } = compile(
    between(browserSource, "  const recordAction =", "\n  const requireTab ="),
    "recordAction",
    {
      NodeCrypto: crypto,
      ACTION_TIMELINE_LIMIT: 50,
      pushBounded: (items: any[], event: any) => items.push(event),
    },
  );
  const tab = { actionTimeline: [] as any[] };
  const failure = new Error("click action failed\nprivate stack");
  const control = new SessionControl("agent");
  const order: number[] = [];
  const first = control.agent("agent", () =>
    recordAction(tab, "click", async () => {
      order.push(1);
      throw failure;
    }),
  );
  const second = control.agent("agent", async () => {
    order.push(2);
    return "next";
  });
  await assert.rejects(first, (error) => error === failure);
  assert.equal(await second, "next");
  assert.deepEqual(order, [1, 2]);
  assert.equal(tab.actionTimeline[0].status, "failed");
  assert.equal(tab.actionTimeline[0].error, "click action failed");
  assert.ok(tab.actionTimeline[0].completedAt);
  await assert.rejects(
    control.agent("other", async () => assert.fail("wrong owner")),
    /another agent/,
  );
  await control.take("human");
  await assert.rejects(
    control.agent("agent", async () => assert.fail("human owns tab")),
    /human controls/,
  );
  await control.release("human");
  assert.equal(await control.agent("agent", async () => "resumed"), "resumed");
  // This is the actual unchanged controller used by the patched server.
  assert.match(browserSource, /tab\.control\.agent\(/);
  assert.match(pageSource, /locator\.click\(\{ \.\.\.options, timeout: timeout\(\) \}\)/);
});

test("a visible target does not scroll the page just to position the agent pointer", async () => {
  let scrolls = 0,
    clicks = 0;
  const locator = {
    boundingBox: async () => ({ x: 15, y: 20, width: 40, height: 30 }),
    scrollIntoViewIfNeeded: async () => {
      scrolls++;
    },
    click: async () => {
      clicks++;
    },
  };
  const page = {
    locator: () => locator,
    viewportSize: () => ({ width: 1280, height: 800 }),
    once() {},
    off() {},
  };
  await pageApi.click(page, { locator: "button" });
  assert.equal(scrolls, 0);
  assert.equal(clicks, 1);
});

test("ambiguous controls are actionable targeting errors, not invalid CSS locators", () => {
  const error = pageApi.toOperationError(
    new Error(
      "locator.boundingBox: strict mode violation: locator('button') resolved to 2 elements",
    ),
  );
  assert.equal(error.tag, "PreviewAutomationExecutionError");
  assert.match(error.message, /matches more than one element/);
});

test("a row replaced during scrolling is located again without repeating the click", async () => {
  let scrolls = 0,
    clicks = 0;
  const locator = {
    boundingBox: async () => ({ x: 0, y: scrolls < 2 ? 1200 : 20, width: 40, height: 30 }),
    scrollIntoViewIfNeeded: async () => {
      if (++scrolls === 1)
        throw new Error("locator.scrollIntoViewIfNeeded: Element is not attached to the DOM");
    },
    click: async () => {
      clicks++;
    },
  };
  const page = {
    locator: () => locator,
    viewportSize: () => ({ width: 1280, height: 800 }),
    once() {},
    off() {},
  };
  await pageApi.click(page, { locator: "button", timeoutMs: 50 });
  assert.equal(scrolls, 2);
  assert.equal(clicks, 1);
});
