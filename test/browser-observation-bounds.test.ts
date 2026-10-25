import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vendor = path.join(root, "vendor/tot-chat");
const pin = JSON.parse(readFileSync(path.join(vendor, "SOURCE.json"), "utf8"));
const patchNames = readdirSync(path.join(vendor, "patches"))
  .filter((name) => name.endsWith(".patch") && name <= "0021-native-snapshot-surface.patch")
  .sort();
const patchedFiles = [
  ...new Set(
    patchNames.flatMap((name) =>
      readFileSync(path.join(vendor, "patches", name), "utf8")
        .split("\n")
        .flatMap((line) => (line.startsWith("+++ b/") ? [line.slice(6)] : [])),
    ),
  ),
];

const compile = (text: string, names: string, bindings: Record<string, unknown> = {}) => {
  const js = stripTypeScriptTypes(text, { mode: "strip" })
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*/gm, "")
    .replace(/\bexport\s+/g, "");
  return new Function(...Object.keys(bindings), `${js}\nreturn { ${names} };`)(
    ...Object.values(bindings),
  );
};

test("patch 0020 reports original omission and literal confirm scope", async (t) => {
  assert.equal(pin.commit, "16918b57d6754d6f145e9b6367c825aa31a740da");
  assert.ok(patchNames.includes("0019-browser-low-latency.patch"));
  assert.ok(patchNames.includes("0020-browser-observation-bounds.patch"));
  assert.equal(
    crypto.createHash("sha256").update(readFileSync(path.join(vendor, pin.archive))).digest("hex"),
    pin.sha256,
  );
  const staging = mkdtempSync(path.join(root, "out/browser-observation-"));
  t.after(() => rmSync(staging, { recursive: true, force: true }));
  const listed = execFileSync("tar", ["-tzf", path.join(vendor, pin.archive)], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const present = patchedFiles.filter((file) => listed.includes(`${file}\n`) || listed.startsWith(file));
  execFileSync("tar", ["-xzf", path.join(vendor, pin.archive), "-C", staging, ...present]);
  for (const name of patchNames) {
    execFileSync("patch", ["--batch", "--fuzz=0", "-p1", "-d", staging], {
      input: readFileSync(path.join(vendor, "patches", name)),
    });
  }
  const pageSource = readFileSync(path.join(staging, "apps/server/src/preview/ServerBrowserPage.ts"), "utf8");
  const httpSource = readFileSync(path.join(staging, "apps/server/src/mcp/McpHttpServer.ts"), "utf8");
  const contract = readFileSync(path.join(staging, "packages/contracts/src/previewAutomation.ts"), "utf8");
  assert.match(contract, /sourceLengths:/);
  assert.match(contract, /not-found-in-scanned-text/);
  const pageApi = compile(pageSource, "snapshot", {
    NodeCrypto: crypto,
    constVoid: () => {},
    PROVIDER_SEND_TURN_MAX_FILE_BYTES: 10_000_000,
  });
  const marker = "Injured reserve (IR): Empty";
  const visible = `${"A".repeat(19_999)}😀${marker}`;
  const tree = `- button "Go" [ref=e1]\n${"line\n".repeat(8_000)}${marker}\n`;
  let evaluations = 0;
  const page = {
    on: () => {},
    once: () => {},
    off: () => {},
    viewportSize: () => ({ width: 800, height: 600 }),
    mainFrame() {
      return page;
    },
    frames() {
      return [page];
    },
    evaluate: async () => {
      evaluations += 1;
      return {
        url: "https://example.test/roster",
        title: "Roster",
        loading: false,
        visibleText: visible,
        interactiveElements: [],
      };
    },
    ariaSnapshot: async () => tree,
    locator: () => {
      throw new Error("confirm does not click");
    },
  };
  const cdp = {
    send: async (method: string) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate") return { result: { value: [] } };
      if (method === "Page.captureScreenshot" || method === "Page.getLayoutMetrics")
        throw new Error(`unexpected ${method}`);
      throw new Error(`Unexpected CDP method ${method}`);
    },
  };
  const input = {
    page,
    cdp,
    renderScale: 1,
    captureImage: false,
    confirm: [marker, "missing-literal"],
    consoleEntries: [],
    networkEntries: [],
    actionTimeline: [],
  };
  const result = await pageApi.snapshot(input);
  assert.equal(Object.hasOwn(result.screenshot, "data"), false);
  assert.equal(JSON.stringify(result).includes("iVBORw0KGgo"), false);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  const nativeCalls: string[] = [];
  const native = await pageApi.snapshot({
    ...input,
    desktop: {},
    captureImage: true,
    renderScale: 2,
    cdp: {
      send: async (method: string, params: unknown) => {
        nativeCalls.push(method);
        if (method === "Page.captureScreenshot") {
          assert.deepEqual(params, { format: "png", fromSurface: false });
          return { data: png.toString("base64") };
        }
        return cdp.send(method);
      },
    },
  });
  assert.equal(nativeCalls.filter((method) => method === "Page.captureScreenshot").length, 1);
  assert.equal(nativeCalls.includes("Page.getLayoutMetrics"), false, "native snapshots need no scaled compositor clip");
  assert.equal(native.screenshot.width, 1, "dimensions come from captured PNG, not Playwright's fallback viewport");
  assert.equal(native.screenshot.height, 1);
  assert.ok(result.sourceLengths.visibleTextChars > 20_000);
  assert.ok(result.sourceLengths.visibleTextBytes > result.sourceLengths.visibleTextChars);
  assert.ok(result.sourceLengths.accessibilityTreeChars > result.accessibilityTree.length);
  assert.equal(result.visibleText.includes(marker), false);
  assert.equal(result.accessibilityTree.endsWith("[ref="), false);
  assert.deepEqual(
    result.confirmations.map((item: { term: string; visibleText: string; accessibilityTree: string; unreadFrames: string }) => ({
      term: item.term,
      visibleText: item.visibleText,
      accessibilityTree: item.accessibilityTree,
      unreadFrames: item.unreadFrames,
    })),
    [
      {
        term: marker,
        visibleText: "found",
        accessibilityTree: "found",
        unreadFrames: "none",
      },
      {
        term: "missing-literal",
        visibleText: "not-found-in-scanned-text",
        accessibilityTree: "not-found-in-scanned-text",
        unreadFrames: "none",
      },
    ],
  );
  const ref = result.accessibilityTree.match(/\[ref=(t3-[^\]]+)\]/)[1];
  assert.match(ref, /^t3-/);
  await assert.rejects(pageApi.snapshot({ ...input, confirm: [""] }), /1 to 120/);
  await assert.rejects(pageApi.snapshot({ ...input, confirm: ["x".repeat(121)] }), /1 to 120/);
  const beforeInvalid = evaluations;
  await assert.rejects(pageApi.snapshot({ ...input, confirm: Array.from({ length: 9 }, () => "x") }), /at most 8/);
  assert.equal(evaluations, beforeInvalid);

  const start = httpSource.indexOf("export const MAX_SNAPSHOT_TEXT_BYTES");
  const end = httpSource.indexOf("export class PreviewScreenshotSaveError");
  const metadataApi = compile(
    httpSource.slice(start, end).replace("export const MAX_SNAPSHOT_TEXT_BYTES", "const MAX_SNAPSHOT_TEXT_BYTES"),
    "boundSnapshotMetadata",
    {
      Buffer,
      Schema: {
        encodeSync: () => JSON.stringify,
        fromJsonString: () => ({}),
        Unknown: {},
      },
    },
  );
  const bounded = metadataApi.boundSnapshotMetadata({
    url: "https://example.test/roster",
    title: "Roster",
    visibleText: "A".repeat(20_000),
    accessibilityTree: `- button [ref=${ref}]\n${"x".repeat(20_000)}`,
    interactiveElements: [],
    consoleEntries: [],
    networkEntries: [],
    actionTimeline: [],
    sourceLengths: result.sourceLengths,
    confirmations: result.confirmations,
  });
  assert.equal(Object.hasOwn(bounded.value, "sourceLengths"), false);
  assert.deepEqual(bounded.value.confirmations, result.confirmations);
  assert.match(bounded.omitted.join("\n"), /visibleText kept \d+ of \d+ characters \(\d+ bytes\)/);
  assert.match(
    bounded.omitted.join("\n"),
    /accessibilityTree kept \d+ of \d+ characters \(\d+ bytes\); omitted tree text was not included and remaining refs stay current/,
  );
  assert.ok(bounded.value.visibleText.length < result.sourceLengths.visibleTextChars);
  const child = {
    parentFrame: () => page,
    evaluate: () => new Promise(() => {}),
  };
  const frames = [page, child];
  const unreadPage = {
    ...page,
    frames: () => frames,
    context: () => ({
      newCDPSession: async () => {
        throw new Error("Only this preview tab's page can be attached");
      },
    }),
  };
  const unread = await pageApi.snapshot({
    ...input,
    page: unreadPage,
    confirm: ["Roster"],
  });
  assert.ok(unread.sourceLengths.unreadFrames >= 1);
  assert.equal(unread.confirmations[0].unreadFrames, "unknown");
  const unreadBounded = metadataApi.boundSnapshotMetadata({
    url: "https://example.test/roster",
    title: "Roster",
    visibleText: unread.visibleText,
    accessibilityTree: unread.accessibilityTree,
    interactiveElements: [],
    consoleEntries: [],
    networkEntries: [],
    actionTimeline: [],
    sourceLengths: unread.sourceLengths,
  });
  assert.match(unreadBounded.omitted.join("\n"), /unread or cross-origin frames are unknown/);
});
