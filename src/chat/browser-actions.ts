import { isRecord } from "../shared/json.ts";
import type { McpResult, McpTool } from "../shared/worker-mcp.ts";
import { BrowserActionUnavailable, BrowserHeldByUser, type DesktopBrowsers } from "../desktop-browser.ts";
import { browserTiming } from "./browser-performance.ts";

export const BROWSER_ACT = "tot_browser_act";
const actions = ["click", "type", "press", "hover", "select", "scroll", "drag", "navigate", "resize"];
const toolFor = (tools: McpTool[], name: string) =>
  tools.find((tool) => tool.name === `preview_${name}` && isRecord(tool.inputSchema));

/** Embed the advertised backend schemas verbatim, including their constraints. */
export function browserActionTool(tools: McpTool[]): McpTool | undefined {
  const snapshot = toolFor(tools, "snapshot");
  const supported = actions.flatMap((kind) => {
    const tool = toolFor(tools, kind);
    return tool
      ? [
          {
            type: "object",
            additionalProperties: false,
            required: ["kind", "input"],
            properties: { kind: { const: kind, type: "string" }, input: tool.inputSchema },
          },
        ]
      : [];
  });
  if (!snapshot || !supported.length) return;
  const wait = toolFor(tools, "wait_for");
  return {
    name: BROWSER_ACT,
    description:
      "Perform one action, optionally wait for a visible result, then inspect the same owned tab. To explore a site, click its rendered controls and scroll its page or feed instead of opening another tab. Scroll one screen at a time and target the scrolling pane with a locator when the site has nested panes. Inspect the result before scrolling or clicking again. Click using action.input.locator='aria-ref=<ref>' from the latest accessibilityTree, including after a scroll. If no accessible target exists, use a current screenshot and convert image pixels to viewport CSS pixels using layoutViewport and screenshot dimensions. Top-level scroll offsets do not describe nested panes. Use resize with observation.includeImage=true for a responsive visual check. Use URLs for entry points or supplied permalinks. Open images in the site's full-size viewer and set observation.includeImage=true to see them. Use its next and previous controls for galleries. A text snapshot or thumbnail does not establish what a full image shows. Navigation defaults to domContentLoaded; explicit readiness is preserved. Semantic waits default to 5s and allow up to 30s. A failed action or wait returns an image when possible (observation.includeImage=false opts out). Use observation.confirm to check requested literal facts before truncation. Bounded or unread-frame text cannot prove absence. A failed read never replays a successful action. Unknown outcomes need inspection before retry. Children use their own authorized tabs.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        tabId: { type: "string", minLength: 1 },
        action: { oneOf: supported },
        ...(wait ? { wait: wait.inputSchema } : {}),
        observation: snapshot.inputSchema,
      },
    },
  } as McpTool;
}

export function browserActionTabId(args: Record<string, unknown>) {
  const input = isRecord(args.action) && isRecord(args.action.input) ? args.action.input : undefined;
  const wait = isRecord(args.wait) ? args.wait : undefined;
  const observation = isRecord(args.observation) ? args.observation : undefined;
  const targets = [args.tabId, input?.tabId, wait?.tabId, observation?.tabId].filter(
    (id) => id !== undefined,
  );
  if (targets.some((id) => typeof id !== "string" || !id.trim()) || new Set(targets).size > 1)
    throw new Error("Compound browser steps must target the same explicit tabId.");
  return targets[0] as string | undefined;
}

export function prepareBrowserAction(
  tools: McpTool[],
  args: Record<string, unknown>,
  visualByDefault = false,
) {
  if (Object.keys(args).some((key) => !["tabId", "action", "wait", "observation"].includes(key)))
    throw new Error("Unsupported compound browser argument.");
  const action = args.action;
  if (
    !isRecord(action) ||
    typeof action.kind !== "string" ||
    !actions.includes(action.kind) ||
    !isRecord(action.input) ||
    Object.keys(action).some((key) => !["kind", "input"].includes(key))
  )
    throw new Error("Select one supported browser action and its backend input.");
  const input = { ...action.input };
  const observation = args.observation === undefined ? {} : args.observation;
  if (!isRecord(observation) || (args.wait !== undefined && !isRecord(args.wait)))
    throw new Error("Browser wait and observation must be backend input objects.");
  const wait = args.wait as Record<string, unknown> | undefined;
  // Reject unsupported fields before executing an action, including unsupported wait options.
  for (const [name, value] of [
    [action.kind, input],
    ["snapshot", observation],
    ...(wait ? [["wait_for", wait]] : []),
  ] as [string, Record<string, unknown>][]) {
    const tool = toolFor(tools, name);
    if (!tool) throw new Error(`The backend does not advertise preview_${name}.`);
    const schema = tool.inputSchema;
    const properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : null;
    if (properties && Object.keys(value).some((key) => !Object.hasOwn(properties, key)))
      throw new Error(`Unsupported preview_${name} input field.`);
  }
  if (action.kind === "navigate" && input.readiness === undefined)
    input.readiness = "domContentLoaded";
  if (wait) {
    if (
      !["locator", "selector", "text", "urlIncludes"].some(
        (key) => typeof wait[key] === "string" && wait[key].trim(),
      ) ||
      (wait.locator !== undefined && wait.selector !== undefined)
    )
      throw new Error("Supply a semantic wait condition and at most one locator or selector.");
    if (
      wait.timeoutMs !== undefined &&
      (typeof wait.timeoutMs !== "number" ||
        !Number.isFinite(wait.timeoutMs) ||
        wait.timeoutMs < 1 ||
        wait.timeoutMs > 30000)
    )
      throw new Error("Compound wait timeoutMs must be between 1 and 30000.");
  }
  for (const key of ["includeImage", "save"])
    if (observation[key] !== undefined && typeof observation[key] !== "boolean")
      throw new Error(`Observation ${key} must be boolean.`);
  const visualAction =
    action.kind === "resize" || action.kind === "hover" || action.kind === "drag" ||
    (typeof input.x === "number" && typeof input.y === "number");
  return {
    tabId: browserActionTabId(args),
    operation: `preview_${action.kind}`,
    input,
    wait: wait ? { ...wait, timeoutMs: Number(wait.timeoutMs ?? 5000) } as Record<string, unknown> & { timeoutMs: number } : undefined,
    observation: {
      ...observation,
      includeImage: observation.includeImage ?? (visualByDefault && visualAction),
    },
    imageRequired: observation.includeImage === true,
    recoveryObservation: { ...observation, includeImage: observation.includeImage ?? true },
  };
}

const TEXT_BUDGET = 20_000;

/** Keep a distinct backend warning. Drop JSON that only repeats structuredContent. */
function diagnosticText(content: McpResult["content"], structured: unknown) {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    if (block.type !== "text" || typeof block.text !== "string") return [];
    const trimmed = block.text.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return [block.text];
    try {
      const parsed = JSON.parse(block.text) as unknown;
      if (!isRecord(parsed) || !isRecord(structured)) return [block.text];
      const subset = Object.keys(parsed).every(
        (key) =>
          Object.hasOwn(structured, key) &&
          JSON.stringify(parsed[key]) === JSON.stringify(structured[key]),
      );
      return subset ? [] : [block.text];
    } catch {
      return [block.text];
    }
  });
}

function clipBytes(value: string, maxBytes: number) {
  if (Buffer.byteLength(value) <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  if (low > 0) {
    const code = value.charCodeAt(low - 1);
    if (code >= 0xd800 && code <= 0xdbff) low -= 1;
  }
  const newline = value.lastIndexOf("\n", low);
  return value.slice(0, newline > 0 ? newline : low);
}

type Step = {
  status: "not_started" | "success" | "failed" | "unknown";
  result?: McpResult;
  error?: string;
};

const stepError = (error: unknown) =>
  (error instanceof Error ? error.message : "Browser step failed.")
    .split(/\r?\n/)[0]!
    .replace(/Bearer\s+\S+|\bsk-[A-Za-z0-9_-]+/gi, "[redacted]")
    .slice(0, 1000);

/** Never retry: a rejected transport call may already have changed the page. */
export async function runBrowserAction(
  plan: ReturnType<typeof prepareBrowserAction>,
  pin: () => ReturnType<DesktopBrowsers["pin"]>,
  assertCurrent: () => void,
  invoke: (operation: string, args: Record<string, unknown>) => Promise<McpResult>,
): Promise<McpResult> {
  return browserTiming("compound", async () => {
    const action: Step = { status: "not_started" };
    const wait: Step = { status: "not_started" };
    const observation: Step = { status: "not_started" };
    let step = action;
    let heldByUser = false;
    let tabId: string | undefined;
    let run:
      | ((
          phase: "action" | "wait" | "observation",
          operation: string,
          input: Record<string, unknown>,
        ) => Promise<boolean>)
      | undefined;
    let images: NonNullable<McpResult["content"]> = [];
    const diagnostics: string[] = [];
    try {
      assertCurrent();
      const target = await pin();
      tabId = target.tabId;
      run = async (
        phase: "action" | "wait" | "observation",
        operation: string,
        input: Record<string, unknown>,
      ) => {
        assertCurrent();
        step.status = "unknown";
        const value = await browserTiming(phase, () =>
          target.run(operation, { ...input, tabId }, (name, args) => {
            assertCurrent();
            return invoke(name, args);
          }),
        );
        if (phase === "observation") {
          if (input.includeImage === true)
            images = value.content?.filter((block) => block.type === "image") ?? [];
          diagnostics.push(...diagnosticText(value.content, value.structuredContent));
        }
        const { content, ...metadata } = value;
        // Backend JSON repeats structuredContent. Keep one tree in textual model history.
        step.result = {
          ...metadata,
          ...(!isRecord(value.structuredContent) && content
            ? { content: content.filter((block) => block.type !== "image") }
            : {}),
        };
        step.status = value.isError ? "failed" : "success";
        return !value.isError;
      };
      if (await run("action", plan.operation, plan.input)) {
        step = wait;
        if (!plan.wait || (await run("wait", "preview_wait_for", plan.wait))) {
          step = observation;
          await run("observation", "preview_snapshot", plan.observation);
        }
      }
    } catch (error) {
      step.error = stepError(error);
      if (error instanceof BrowserHeldByUser || error instanceof BrowserActionUnavailable) {
        heldByUser = error instanceof BrowserHeldByUser;
        step.status = "failed";
      }
    }
    // Keep the action's failure/uncertainty, but give the model evidence of a blocking modal.
    // Reuse the pinned route and authority checks; never replay an action or move devices.
    if (run && !heldByUser && action.status !== "not_started" && observation.status === "not_started") {
      step = observation;
      try {
        await run("observation", "preview_snapshot", plan.recoveryObservation);
      } catch (error) {
        observation.error = stepError(error);
      }
    }
    if (
      plan.observation.includeImage === true &&
      observation.status === "success" &&
      !images.length
    ) {
      if (plan.imageRequired) observation.status = "failed";
      observation.error =
        "The tab returned text without an image. Inspect the same tab with tot_browser_snapshot includeImage=true before drawing visual conclusions.";
    }
    const structuredContent = {
      ...(tabId ? { tabId } : {}),
      action,
      ...(plan.wait ? { wait } : {}),
      observation,
      ...(heldByUser
        ? { guidance: step.error }
        : action.status === "success" &&
      (observation.status !== "success" || (plan.wait && wait.status !== "success"))
        ? {
            guidance:
              "The action succeeded, but its wait or observation did not. Do not replay it; inspect the returned state or the same tab separately.",
          }
        : action.status === "unknown"
          ? {
              guidance:
                "Action outcome is unknown; timeout does not prove cancellation. Inspect before deciding whether to retry.",
            }
          : action.status === "failed"
            ? {
                guidance:
                  "The action failed. Inspect the returned page and image for dialogs, overlays or a changed target before deciding whether to retry. A timeout is not proof of a broken browser.",
              }
            : {}),
    };
    const guidance =
      typeof structuredContent.guidance === "string" ? structuredContent.guidance : "";
    const nested = isRecord(observation.result?.structuredContent)
      ? observation.result.structuredContent
      : undefined;
    let note = "";
    const parts = () =>
      [guidance, note, ...diagnostics, JSON.stringify(structuredContent)].filter(Boolean);
    const size = () => parts().reduce((total, part) => total + Buffer.byteLength(part), 0);
    const shrink = (field: "visibleText" | "accessibilityTree") => {
      if (!nested || typeof nested[field] !== "string" || nested[field].length === 0) return false;
      const over = size() - TEXT_BUDGET;
      const next = clipBytes(nested[field], Math.max(0, Buffer.byteLength(nested[field]) - over));
      nested[field] = next === nested[field] ? "" : next;
      return true;
    };
    if (size() > TEXT_BUDGET) {
      note =
        "Compound result was bounded to 20000 bytes. Nested snapshot text was shortened; remaining accessibilityTree refs stay current. Backend omission counts are unchanged.";
      for (let attempt = 0; size() > TEXT_BUDGET && attempt < 8; attempt++) {
        if (shrink("visibleText")) continue;
        if (shrink("accessibilityTree")) continue;
        break;
      }
    }
    return {
      isError:
        action.status !== "success" ||
        (Boolean(plan.wait) && wait.status !== "success") ||
        observation.status !== "success",
      structuredContent,
      content: [...parts().map((text) => ({ type: "text" as const, text })), ...images],
    };
  });
}
