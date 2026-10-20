import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, MessageId } from "@t3tools/contracts";
import {
  htmlRenderTheme,
  HTML_RENDER_DEFAULT_FONTS,
  injectHtmlRenderBootstrap,
} from "@t3tools/shared/htmlRender";
import { T3_CODE_DARK_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { MessagesTimeline } from "./MessagesTimeline";
import "~/index.css";

const asset = vi.hoisted(() => ({ url: "" }));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: () => ({ _tag: "Success", url: asset.url, expiresAt: Date.now() + 3600000 }),
  useAssetUrlRefresh: () => async () => asset.url,
}));
vi.mock(import("~/hooks/useHtmlRenderTheme"), async (original) => ({
  ...(await original()),
  useHtmlRenderTheme: () =>
    htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark", HTML_RENDER_DEFAULT_FONTS),
}));

it("keeps native inline HTML alive across streamed text, phone resizing and reload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const html = injectHtmlRenderBootstrap(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:16px;font:16px system-ui}section{display:grid;gap:12px}button{min-height:44px}</style></head><body><section><h2>Safe native visualization</h2><button>Counter</button><output>0</output></section><script>let count=0;const report=()=>parent.postMessage({kind:'tot-visual-check',count,width:innerWidth},'*');addEventListener('message',e=>{if(e.data==='increment'){document.querySelector('output').textContent=String(++count);report()}if(e.data==='report')report()});addEventListener('resize',report);report();</script></body></html>`,
  );
  asset.url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const container = document.body.appendChild(document.createElement("div"));
  container.style.cssText = "height:800px;width:760px;display:flex;flex-direction:column";
  let root = createRoot(container);
  let state: { count: number; width: number } | null = null;
  const receive = (event: MessageEvent) => {
    if (event.data?.kind === "tot-visual-check") state = event.data;
  };
  window.addEventListener("message", receive);
  const environmentId = EnvironmentId.make("environment-local");
  const render = async (step: number, streaming = true) => {
    await act(async () =>
      root.render(
        <MessagesTimeline
          isWorking={streaming}
          activeTurnInProgress={streaming}
          listRef={createRef()}
          latestRun={null}
          runs={[]}
          turnDiffSummaries={[]}
          routeThreadKey="environment-local:tot-chat:synthetic-visual"
          onOpenTurnDiff={() => {}}
          onOpenThread={() => {}}
          onForkFromRun={async () => {}}
          onRollbackCheckpoint={() => {}}
          supportsConversationRollback={false}
          onRevertToTurnCount={() => {}}
          isRevertingCheckpoint={false}
          onImageExpand={() => {}}
          activeThreadEnvironmentId={environmentId}
          markdownCwd={undefined}
          resolvedTheme="light"
          timestampFormat="locale"
          workspaceRoot={undefined}
          anchorMessageId={null}
          onAnchorReady={() => {}}
          onAnchorSizeChanged={() => {}}
          contentInsetEndAdjustment={0}
          liveFollowEnabled={false}
          onIsAtEndChange={() => {}}
          onManualNavigation={() => {}}
          timelineEntries={[
            {
              id: "visual",
              kind: "html-render",
              runId: null,
              createdAt: "2026-10-19T00:00:00Z",
              htmlRender: {
                attachmentId: "safe-visual",
                title: "Safe native visualization",
                height: 300,
              },
            },
            {
              id: "reply",
              kind: "message",
              createdAt: "2026-10-19T00:00:01Z",
              message: {
                id: MessageId.make("reply"),
                role: "assistant",
                text: `Streaming text step ${step}.`,
                runId: null,
                createdAt: "2026-10-19T00:00:01Z",
                updatedAt: "2026-10-19T00:00:01Z",
                streaming,
              },
            },
          ]}
        />,
      ),
    );
  };
  try {
    await render(0);
    await vi.waitFor(() => expect(state?.count).toBe(0));
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    frame.contentWindow!.postMessage("increment", "*");
    await vi.waitFor(() => expect(state?.count).toBe(1));
    for (let step = 1; step <= 5; step++) {
      await render(step);
      expect(container.querySelector("iframe")).toBe(frame);
      expect(container.textContent).toContain(`Streaming text step ${step}.`);
    }
    container.style.width = "360px";
    await vi.waitFor(() => expect(frame.getBoundingClientRect().width).toBeLessThanOrEqual(360));
    frame.contentWindow!.postMessage("report", "*");
    await vi.waitFor(() => {
      expect(state?.count).toBe(1);
      expect(state!.width).toBeLessThanOrEqual(360);
    });
    expect(container.querySelector('[aria-label="Loading Safe native visualization"]')).toBeNull();
    await act(async () => root.unmount());
    state = null;
    root = createRoot(container);
    await render(5, false);
    await vi.waitFor(() => expect(state?.count).toBe(0));
    expect(container.querySelector("iframe")).not.toBe(frame);
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener("message", receive);
    URL.revokeObjectURL(asset.url);
    container.remove();
    vi.unstubAllGlobals();
  }
});
