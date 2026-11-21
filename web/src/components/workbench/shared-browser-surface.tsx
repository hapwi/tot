import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  RotateCwIcon,
  MousePointer2Icon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { SurfaceState } from "./surface-state";
import { Address, BrowserMenu } from "./browser-surface";
import { DeviceToolbar } from "./device-toolbar";
import { BrowserScreenshotMenu } from "./browser-screenshot-menu";
import { validViewport, type BrowserViewport } from "../../../../desktop/browser-viewport";
import { useSharedBrowsers, useSharedBrowserState } from "./shared-browser-context";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSurfaceActive } from "./surface-active";
import {
  browserAddress,
  browserTitle,
  externalBrowserAddress,
  type BrowserTab,
} from "@/lib/browser/types";
import { surfaces, type BrowserSurface, type Surface } from "@/lib/workbench";
import { isMiniChatShortcut, type PreviewCommand, type PreviewTab } from "@/lib/workbench-bridge";
import {
  createPreviewStreamClient,
  createPreviewFramePainter,
  previewStreamControlLabel,
  previewStreamModifiers,
  previewStreamPointerPlacement,
  uploadPreviewStreamFiles,
  type PreviewStreamClient,
  type PreviewStreamControl,
  type PreviewStreamViewport,
  type PreviewStreamFileChooser,
  type PreviewStreamDownload,
  type PreviewStreamInput,
} from "@/lib/browser/server-browser-stream";

const enabledControls = new Set(["hardReload", "zoom", "colorScheme", "clearData"]);
const zooms = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
] as const;

export function SharedBrowserView({
  surface,
  onRebind,
  onCapture,
}: {
  surface: BrowserSurface;
  onRebind: (surface: Surface) => void;
  onCapture: (file: File) => void;
}) {
  const browser = useSharedBrowsers()!;
  const state = useSharedBrowserState();
  const [error, setError] = useState<string | null>(null);
  const opening = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const tab = state.tabs.find((tab) => browser.key(tab) === surface.tabId);
  if (tab) return <SharedPage key={browser.key(tab)} tab={tab} onCapture={onCapture} />;
  return (
    <section className="flex h-full flex-col gap-4 p-5">
      {(error || state.error) && <SurfaceState kind="error" message={error || state.error!} />}
      {!surface.pending ? (
        <SurfaceState
          kind="empty"
          title={state.connected ? "This browser tab has closed" : "Connecting to the browser…"}
        />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Open a page here. Tot can use its other tabs in the background.
          </p>
          <Address
            loading={busy}
            initial=""
            large
            onOpen={(url) => {
              if (opening.current) return;
              opening.current = true;
              setBusy(true);
              setError(null);
              void browser
                .open(url)
                .then((tab) => {
                  if (mounted.current)
                    onRebind(surfaces.browser(browser.key(tab), false, surface.projectId));
                })
                .catch((error) =>
                  setError(error instanceof Error ? error.message : "The browser could not open."),
                )
                .finally(() => {
                  opening.current = false;
                  setBusy(false);
                });
            }}
          />
        </>
      )}
    </section>
  );
}

function SharedPage({ tab, onCapture }: { tab: BrowserTab; onCapture: (file: File) => void }) {
  return <SharedPageContent model={useSharedPageController({ tab, onCapture })} />;
}

function useSharedPageController({
  tab,
  onCapture,
}: {
  tab: BrowserTab;
  onCapture: (file: File) => void;
}) {
  const browser = useSharedBrowsers()!;
  const state = useSharedBrowserState();
  const active = useSurfaceActive();
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const client = useRef<PreviewStreamClient | null>(null);
  const viewport = useRef<PreviewStreamViewport>({ width: 1, height: 1 });
  const [deviceViewport, setDeviceViewport] = useState<BrowserViewport | null>(null);
  const deviceViewportRef = useRef(deviceViewport);
  useLayoutEffect(() => {
    deviceViewportRef.current = deviceViewport;
  }, [deviceViewport]);
  const [control, setControl] = useState<PreviewStreamControl | null>(null);
  const [agentCursor, setAgentCursor] =
    useState<ReturnType<typeof previewStreamPointerPlacement>>(null);
  const [connected, setConnected] = useState(false);
  const [painted, setPainted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chooser, setChooser] = useState<PreviewStreamFileChooser | null>(null);
  const [download, setDownload] = useState<PreviewStreamDownload | null>(null);
  const [clipboard, setClipboard] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [retry, setRetry] = useState(0);
  const refused = useRef(0);
  const moveFrame = useRef(0);
  const pendingMove = useRef<PreviewStreamInput | null>(null);
  // A trackpad fires wheel events far faster than the host can scroll; one sum per frame keeps up.
  const pendingWheel = useRef<Extract<PreviewStreamInput, { type: "wheel" }> | null>(null);
  const canInput = connected && control?.controller === "you" && control.canOperate;
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const systemColorScheme = systemDark ? "dark" : "light";
  useEffect(() => {
    if (
      !active ||
      !canInput ||
      (tab.colorScheme ?? "system") !== "system" ||
      tab.systemColorScheme === systemColorScheme
    )
      return;
    void browser.rpc
      .request(
        "preview.adjust",
        {
          threadId: tab.threadId,
          tabId: tab.tabId,
          systemColorScheme,
        },
        { mutation: true },
      )
      .catch((reason) => setError(String(reason)));
  }, [
    active,
    canInput,
    browser,
    tab.threadId,
    tab.tabId,
    tab.colorScheme,
    tab.systemColorScheme,
    systemColorScheme,
  ]);

  const send = (input: PreviewStreamInput) => client.current?.send(input) ?? false;
  useEffect(() => {
    setAgentCursor(null);
    if (!active || !canvas.current || !host.current) return;
    setPainted(false);
    setConnected(false);
    setControl(null);
    let live = true;
    const element = host.current;
    const painter = createPreviewFramePainter(canvas.current, () => {
      if (live) setPainted(true);
    });
    const access = {
      httpBase: `${location.origin}/api/preview-stream`,
      wsBase: `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/preview-stream`,
      credentials: true,
      query: {},
    };
    const size = () =>
      deviceViewportRef.current ?? {
        width: Math.max(240, Math.min(1920, Math.round(element.clientWidth))),
        height: Math.max(240, Math.min(1080, Math.round(element.clientHeight))),
      };
    const stream = createPreviewStreamClient(
      { access, threadId: tab.threadId, tabId: tab.tabId, maxWidth: 1920, maxHeight: 1080 },
      {
        onFrame: painter.paint,
        onViewport: (next) => {
          viewport.current = next;
          setAgentCursor(null);
        },
        onPointer: (pointer) => {
          const page = canvas.current;
          if (live && page)
            setAgentCursor(
              previewStreamPointerPlacement(pointer, viewport.current, page, {
                width: page.clientWidth,
                height: page.clientHeight,
              }),
            );
        },
        onControl: (next) => {
          setControl(next);
          if (next.controller === "you") stream.send({ type: "resize", ...size() });
        },
        onConnectedChange: (next) => {
          if (live) {
            setConnected(next);
            if (!next) setAgentCursor(null);
            if (next) {
              refused.current = 0;
              setError(null);
            }
          }
        },
        onUnauthorized: () => {
          if (!live) return;
          if (++refused.current > 2) {
            setError(
              "Could not connect to the browser on the Tot host. Retry after checking its browser setup or reconnecting Tot.",
            );
            return;
          }
          void fetch("/api/chat/browser-session", {
            method: "POST",
            credentials: "same-origin",
            headers: { "x-tot-request": "1" },
          })
            .then((response) => {
              if (!response.ok) throw Error("Browser authorization failed.");
              if (live) setRetry((value) => value + 1);
            })
            .catch((reason) => {
              if (live) setError(String(reason));
            });
        },
        onGone: () => {
          if (live) {
            setError("This browser tab has closed.");
            void browser.refresh(tab.threadId).catch((reason) => browser.failed(reason));
          }
        },
        onHostSetup: () =>
          setError(
            "The Tot host needs its browser runtime set up. Open host settings before retrying.",
          ),
        onFileChooser: setChooser,
        onDownload: setDownload,
        onClipboard: setClipboard,
        onPopup: () => {
          void browser.refresh(tab.threadId).catch((reason) => browser.failed(reason));
        },
      },
    );
    client.current = stream;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      setAgentCursor(null);
      clearTimeout(timer);
      cancelAnimationFrame(moveFrame.current);
      moveFrame.current = 0;
      pendingMove.current = null;
      pendingWheel.current = null;
      timer = setTimeout(() => stream.send({ type: "resize", ...size() }), 150);
    });
    observer.observe(element);
    return () => {
      live = false;
      clearTimeout(timer);
      observer.disconnect();
      painter.stop();
      stream.stop();
      client.current = null;
    };
  }, [active, browser, tab.threadId, tab.tabId, retry]);
  const point = (event: { clientX: number; clientY: number }) => {
    const element = canvas.current!;
    const rect = element.getBoundingClientRect();
    // T3's streamed canvas uses contain sizing: fixed/device viewports must not stretch.
    const scale = Math.min(rect.width / element.width, rect.height / element.height);
    const width = element.width * scale,
      height = element.height * scale;
    return {
      x: Math.max(
        0,
        Math.min(
          viewport.current.width,
          Math.round(
            ((event.clientX - rect.left - (rect.width - width) / 2) * viewport.current.width) /
              width,
          ),
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          viewport.current.height,
          Math.round(
            ((event.clientY - rect.top - (rect.height - height) / 2) * viewport.current.height) /
              height,
          ),
        ),
      ),
    };
  };
  useEffect(() => {
    const element = canvas.current;
    if (!element || !canInput) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      const pending = pendingWheel.current;
      pendingWheel.current = {
        type: "wheel",
        ...point(event),
        deltaX: (pending?.deltaX ?? 0) + event.deltaX * factor,
        deltaY: (pending?.deltaY ?? 0) + event.deltaY * factor,
        modifiers: previewStreamModifiers(event),
      };
      scheduleFlush();
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [canInput]);
  useEffect(
    () => setPrompt(control?.dialog?.defaultValue ?? ""),
    [control?.dialog?.message, control?.dialog?.defaultValue],
  );
  function flushInput() {
    cancelAnimationFrame(moveFrame.current);
    moveFrame.current = 0;
    const move = pendingMove.current;
    const wheel = pendingWheel.current;
    pendingMove.current = null;
    pendingWheel.current = null;
    if (move) client.current?.send(move);
    if (wheel) client.current?.send(wheel);
  }
  function scheduleFlush() {
    if (!moveFrame.current) moveFrame.current = requestAnimationFrame(flushInput);
  }
  const pointer = (event: PointerEvent<HTMLCanvasElement>, action: "move" | "down" | "up") => {
    if (!canInput) return;
    event.preventDefault();
    if (action === "down") {
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const input: PreviewStreamInput = {
      type: "mouse",
      action,
      ...point(event),
      button:
        action === "move"
          ? "none"
          : event.button === 0
            ? "left"
            : event.button === 1
              ? "middle"
              : "right",
      buttons: event.buttons,
      clickCount: action === "move" ? 0 : event.detail || 1,
      modifiers: previewStreamModifiers(event),
    };
    if (action === "move") {
      pendingMove.current = input;
      scheduleFlush();
    } else {
      flushInput();
      send(input);
    }
  };
  const key = (event: KeyboardEvent<HTMLCanvasElement>, action: "down" | "up") => {
    if (!canInput || (event.key === "Tab" && event.shiftKey)) return;
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (
        key === "v" ||
        (!event.altKey &&
          ((key === "t" && !event.shiftKey) ||
            (isMiniChatShortcut(event) && event.currentTarget.closest("#workbench[data-overlay]"))))
      )
        return;
    }
    event.preventDefault();
    send({
      type: "key",
      action,
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      modifiers: previewStreamModifiers(event),
      ...(event.key.length === 1 && !event.ctrlKey && !event.metaKey ? { text: event.key } : {}),
    });
  };
  const address = browserAddress(tab);
  const changeViewport = async (next: BrowserViewport | null) => {
    if (!canInput) throw new Error("Take control of this host browser before resizing its page.");
    if (next && !validViewport(next.width, next.height))
      throw new Error("Choose supported viewport dimensions.");
    const size = next ?? {
      width: Math.max(240, Math.min(1920, Math.round(host.current?.clientWidth ?? 1280))),
      height: Math.max(240, Math.min(1080, Math.round(host.current?.clientHeight ?? 800))),
    };
    if (!send({ type: "resize", width: size.width, height: size.height }))
      throw new Error("The browser connection is not ready. Retry when connected.");
    deviceViewportRef.current = next;
    setDeviceViewport(next);
  };
  const manual: PreviewTab = {
    id: tab.tabId,
    projectId: null,
    url: address,
    title: browserTitle(tab),
    loading: tab.navStatus._tag === "Loading",
    canGoBack: tab.canGoBack,
    canGoForward: tab.canGoForward,
    error: null,
    zoomFactor: tab.zoomFactor ?? 1,
    colorScheme: tab.colorScheme ?? "system",
    viewport: deviceViewport,
  };
  const adjust = (input: PreviewCommand) => {
    const payload: Parameters<typeof browser.rpc.request<"preview.adjust">>[1] = {
      threadId: tab.threadId,
      tabId: tab.tabId,
    };
    if (input.type === "hardReload") payload.hardReload = true;
    if (input.type === "clearData") payload.clear = input.data;
    if (input.type === "colorScheme") payload.colorScheme = input.value;
    if (input.type === "zoom") {
      const index = zooms.indexOf((tab.zoomFactor ?? 1) as (typeof zooms)[number]);
      payload.zoomFactor =
        input.value === "reset"
          ? 1
          : zooms[Math.max(0, Math.min(zooms.length - 1, index + (input.value === "in" ? 1 : -1)))];
    }
    void browser.rpc
      .request("preview.adjust", payload, { mutation: true })
      .catch((reason) => setError(String(reason)));
  };

  return {
    address,
    adjust,
    agentCursor,
    browser,
    canInput,
    canvas,
    changeViewport,
    chooser,
    clipboard,
    connected,
    control,
    deviceViewport,
    download,
    error,
    host,
    key,
    manual,
    onCapture,
    painted,
    pointer,
    prompt,
    refused,
    send,
    setClipboard,
    setError,
    setPrompt,
    setRetry,
    state,
    tab,
  };
}

function SharedPageContent({ model }: { model: ReturnType<typeof useSharedPageController> }) {
  const {
    address,
    adjust,
    agentCursor,
    browser,
    canInput,
    canvas,
    changeViewport,
    chooser,
    clipboard,
    connected,
    control,
    deviceViewport,
    download,
    error,
    host,
    key,
    manual,
    onCapture,
    painted,
    pointer,
    prompt,
    refused,
    send,
    setClipboard,
    setError,
    setPrompt,
    setRetry,
    state,
    tab,
  } = model;
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div
        role="toolbar"
        aria-label="Browser controls"
        className="flex shrink-0 items-center gap-1 px-2 py-1.5 [&_svg]:size-4"
      >
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          disabled={!canInput || !tab.canGoBack}
          onClick={() => send({ type: "history", delta: -1 })}
        >
          <ArrowLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          disabled={!canInput || !tab.canGoForward}
          onClick={() => send({ type: "history", delta: 1 })}
        >
          <ArrowRightIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Reload"
          disabled={!canInput}
          onClick={() => send({ type: "reload" })}
        >
          <RotateCwIcon />
        </Button>
        <Address
          loading={tab.navStatus._tag === "Loading" || (connected && !painted)}
          initial={address}
          favorite={{ url: address, title: manual.title }}
          onOpen={(url) => {
            if (!send({ type: "navigate", url }))
              setError("Take control before navigating this tab.");
          }}
        />
        <BrowserScreenshotMenu
          disabled={!painted}
          capture={() =>
            new Promise<File>((resolve, reject) => {
              const frame = canvas.current;
              if (!frame) {
                reject(new Error("The browser page is unavailable."));
                return;
              }
              frame.toBlob((blob) => {
                if (blob) resolve(new File([blob], "browser.png", { type: "image/png" }));
                else reject(new Error("Couldn't capture the browser page."));
              }, "image/png");
            })
          }
          onAttach={onCapture}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Open externally"
          disabled={!externalBrowserAddress(address, location.origin)}
          title={
            externalBrowserAddress(address, location.origin)
              ? "Open on this device"
              : "This address runs on the Tot host; use the shared browser here."
          }
          onClick={() => window.open(address, "_blank", "noopener,noreferrer")}
        >
          <ExternalLinkIcon />
        </Button>
        <SharedPageContentBrowserMenu
          sectionState={{
            manual,
            address,
            canInput,
            adjust,
            changeViewport,
            deviceViewport,
            host,
            setError,
          }}
        />
      </div>
      {deviceViewport && (
        <DeviceToolbar viewport={deviceViewport} disabled={!canInput} onChange={changeViewport} />
      )}
      <SharedPageContentDetails sectionState={{ control, connected, send }} />
      {(error || state.error) && (
        <SurfaceState
          kind="error"
          message={error || state.error!}
          onRetry={() => {
            setError(null);
            refused.current = 0;
            setRetry((value) => value + 1);
            void browser.refresh(tab.threadId).catch((reason) => browser.failed(reason));
          }}
        />
      )}
      {tab.navStatus._tag === "LoadFailed" && (
        <SurfaceState kind="error" message={tab.navStatus.description} />
      )}
      <SharedPageContentDetails2
        sectionState={{
          host,
          canvas,
          pointer,
          key,
          canInput,
          send,
          agentCursor,
          control,
          painted,
          connected,
        }}
      />
      {control?.dialog && (
        <dialog
          open
          aria-label="Website dialog"
          className="static m-0 w-full max-w-none border-0 border-t bg-background p-3 text-sm text-foreground"
        >
          <p>{control.dialog.message}</p>
          {control.dialog.type === "prompt" && (
            <input
              aria-label="Website response"
              className="rounded border p-2"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          )}
          <Button disabled={!canInput} onClick={() => send({ type: "dialog", accept: false })}>
            Cancel
          </Button>
          <Button
            disabled={!canInput}
            onClick={() =>
              send({
                type: "dialog",
                accept: true,
                promptText: prompt,
              })
            }
          >
            OK
          </Button>
        </dialog>
      )}
      {chooser && (
        <div className="border-t p-3">
          <label className="text-sm">
            Choose files for this website
            <input
              type="file"
              accept={chooser.accept}
              multiple={chooser.multiple}
              disabled={!canInput}
              onChange={(event) =>
                void uploadPreviewStreamFiles(chooser, Array.from(event.target.files ?? [])).catch(
                  (reason) => setError(String(reason)),
                )
              }
            />
          </label>
          <Button
            onClick={() =>
              void uploadPreviewStreamFiles(chooser, []).catch((reason) => setError(String(reason)))
            }
          >
            Cancel
          </Button>
        </div>
      )}
      {download && (
        <a
          className="border-t p-3 text-sm underline"
          href={download.url}
          download={download.fileName}
        >
          Download {download.fileName}
        </a>
      )}
      {clipboard !== null && (
        <Button
          variant="ghost"
          onClick={() =>
            void navigator.clipboard
              .writeText(clipboard)
              .then(() => setClipboard(null))
              .catch((reason) => setError(String(reason)))
          }
        >
          Copy website text to clipboard
        </Button>
      )}
    </section>
  );
}

// Adapted from T3 Code AgentCursorMark (MIT), revision 80a2351fcb90.
// Copyright (c) 2026 T3 Tools Inc. See ../../lib/chat/LICENSE.t3.
function AgentBrowserCursor({
  phase,
  sequence,
  left,
  top,
}: {
  phase: "move" | "click";
  sequence: number;
  left: number;
  top: number;
}) {
  const [inactive, setInactive] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setInactive(sequence), 700);
    return () => clearTimeout(timer);
  }, [sequence]);
  return (
    <div
      aria-hidden="true"
      data-agent-browser-cursor
      className="pointer-events-none absolute left-0 top-0 z-40 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none"
      style={{
        opacity: inactive === sequence ? 0.35 : 1,
        transform: `translate3d(${left}px,${top}px,0)`,
      }}
    >
      {phase === "click" && inactive !== sequence && (
        <span
          key={sequence}
          className="absolute -left-1 -top-1 size-5 animate-ping rounded-full bg-primary/30 motion-reduce:animate-none"
          style={{
            animationDuration: "450ms",
            animationIterationCount: 1,
            animationFillMode: "forwards",
          }}
        />
      )}
      <MousePointer2Icon className="relative size-5 fill-background text-primary drop-shadow-sm" />
    </div>
  );
}

function SharedPageContentDetails({
  sectionState,
}: {
  sectionState: {
    control: Parameters<typeof SharedPageContent>[0]["model"]["control"];
    connected: Parameters<typeof SharedPageContent>[0]["model"]["connected"];
    send: Parameters<typeof SharedPageContent>[0]["model"]["send"];
  };
}) {
  const { control, connected, send } = sectionState;
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
      <span>{previewStreamControlLabel(control)}</span>
      <Button
        variant="ghost"
        size="sm"
        disabled={!connected || !control?.canOperate || control.controller === "another-viewer"}
        onClick={() =>
          send({ type: control?.controller === "you" ? "releaseControl" : "takeControl" })
        }
      >
        {control?.controller === "you" ? "Hand back" : "Take over"}
      </Button>
    </div>
  );
}

function SharedPageContentBrowserMenu({
  sectionState,
}: {
  sectionState: {
    manual: Parameters<typeof SharedPageContent>[0]["model"]["manual"];
    address: Parameters<typeof SharedPageContent>[0]["model"]["address"];
    canInput: Parameters<typeof SharedPageContent>[0]["model"]["canInput"];
    adjust: Parameters<typeof SharedPageContent>[0]["model"]["adjust"];
    changeViewport: Parameters<typeof SharedPageContent>[0]["model"]["changeViewport"];
    deviceViewport: Parameters<typeof SharedPageContent>[0]["model"]["deviceViewport"];
    host: Parameters<typeof SharedPageContent>[0]["model"]["host"];
    setError: Parameters<typeof SharedPageContent>[0]["model"]["setError"];
  };
}) {
  const { manual, address, canInput, adjust, changeViewport, deviceViewport, host, setError } =
    sectionState;
  return (
    <BrowserMenu
      tab={manual}
      web={/^https?:/.test(address)}
      unavailable={(capability) =>
        capability === "deviceToolbar" ? !canInput : !enabledControls.has(capability)
      }
      command={adjust}
      onToggleDeviceToolbar={() =>
        void changeViewport(
          deviceViewport
            ? null
            : {
                width: Math.max(240, Math.min(1920, Math.round(host.current?.clientWidth ?? 1280))),
                height: Math.max(
                  240,
                  Math.min(1080, Math.round(host.current?.clientHeight ?? 800) - 38),
                ),
              },
        ).catch((reason) => setError(String(reason)))
      }
    />
  );
}

function SharedPageContentDetails2({
  sectionState,
}: {
  sectionState: {
    host: Parameters<typeof SharedPageContent>[0]["model"]["host"];
    canvas: Parameters<typeof SharedPageContent>[0]["model"]["canvas"];
    pointer: Parameters<typeof SharedPageContent>[0]["model"]["pointer"];
    key: Parameters<typeof SharedPageContent>[0]["model"]["key"];
    canInput: Parameters<typeof SharedPageContent>[0]["model"]["canInput"];
    send: Parameters<typeof SharedPageContent>[0]["model"]["send"];
    agentCursor: Parameters<typeof SharedPageContent>[0]["model"]["agentCursor"];
    control: Parameters<typeof SharedPageContent>[0]["model"]["control"];
    painted: Parameters<typeof SharedPageContent>[0]["model"]["painted"];
    connected: Parameters<typeof SharedPageContent>[0]["model"]["connected"];
  };
}) {
  const { host, canvas, pointer, key, canInput, send, agentCursor, control, painted, connected } =
    sectionState;
  return (
    <div ref={host} className="relative min-h-0 flex-1 overflow-hidden bg-background">
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="Shared browser page"
        className="absolute inset-0 h-full w-full object-contain outline-none"
        style={{ touchAction: "none" }}
        onPointerDown={(event) => pointer(event, "down")}
        onPointerUp={(event) => pointer(event, "up")}
        onPointerMove={(event) => pointer(event, "move")}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => key(event, "down")}
        onKeyUp={(event) => key(event, "up")}
        onPaste={(event) => {
          if (canInput) {
            event.preventDefault();
            send({ type: "text", text: event.clipboardData.getData("text/plain") });
          }
        }}
      />
      {agentCursor && control?.controller !== "you" && control?.controller !== "another-viewer" && (
        <AgentBrowserCursor {...agentCursor} />
      )}
      {!painted && !connected && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted-foreground">
          Connecting to browser…
        </div>
      )}
    </div>
  );
}
