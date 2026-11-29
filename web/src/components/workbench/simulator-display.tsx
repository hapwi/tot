import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  createDeviceStreamClient,
  type DeviceScreenSize,
  type DeviceStreamClient,
  type DeviceStreamStatus,
} from "../../../../backend/packages/client-runtime/src/device/stream";
import { Button } from "@/components/ui/button";
import { CameraIcon, SmartphoneIcon, RotateCwIcon } from "@/components/icons";

async function captureSimulatorScreen(
  endpoint: URL,
  hostId: string,
  deviceId: string,
  signal: AbortSignal,
) {
  const url = new URL(`${endpoint.pathname}/vendor/serve-sim/api/screenshot`, endpoint);
  url.search = new URLSearchParams({ hostId, device: deviceId, format: "png" }).toString();
  const response = await fetch(url, {
    method: "POST",
    credentials: "include",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) {
    throw new Error("The Mac couldn’t capture the simulator screen.");
  }
  return response.blob();
}

export function SimulatorDisplay({
  hostId,
  deviceId,
  name,
  basePath,
  hostFailure,
  onCheckHost,
  onCapture,
}: {
  hostId: string;
  deviceId: string;
  name: string;
  basePath: string;
  hostFailure?: string;
  onCheckHost: () => void;
  onCapture: (file: File) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const lastFrame = useRef<HTMLCanvasElement>(null);
  const wasLive = useRef(false);
  const [hasFrame, setHasFrame] = useState(false);
  const fallback = useRef<HTMLImageElement>(null);
  const stream = useRef<DeviceStreamClient | null>(null);
  const pointer = useRef<number | null>(null);
  const moveFrame = useRef<number | null>(null);
  const point = useRef({ x: 0.5, y: 0.5 });
  const keys = useRef(new Map<string, KeyboardEvent>());
  const captureRequest = useRef<AbortController | null>(null);
  const screenshotEndpoint = useRef<URL | null>(null);
  const [still, setStill] = useState<string>();
  const [captureError, setCaptureError] = useState<string>();
  const [capturing, setCapturing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<DeviceStreamStatus>("connecting");
  const [detail, setDetail] = useState<string>();
  const [screen, setScreen] = useState<DeviceScreenSize>();
  const [mjpeg, setMjpeg] = useState<string>();
  const [inputReady, setInputReady] = useState(false);

  useEffect(() => {
    if (!canvas.current) return;
    const endpoint = new URL(basePath, location.origin);
    if (endpoint.origin !== location.origin || endpoint.pathname !== "/api/device-hub") {
      setStatus("error");
      setDetail("The live screen endpoint was not recognized.");
      return;
    }
    screenshotEndpoint.current = new URL(endpoint);
    const httpBase = endpoint.href;
    endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
    setStatus("connecting");
    setDetail(undefined);
    setMjpeg(undefined);
    setInputReady(false);
    setCapturing(false);
    setCaptureError(undefined);
    const client = createDeviceStreamClient(
      {
        platform: "ios",
        deviceId,
        preferHttpVideo: true,
        access: { httpBase, wsBase: endpoint.href, query: { hostId }, credentials: true },
      },
      canvas.current,
      {
        onStatus: (next, reason) => {
          if (next !== "streaming" && wasLive.current) {
            const source = fallback.current?.naturalWidth ? fallback.current : canvas.current;
            const snapshot = lastFrame.current;
            if (source && snapshot) {
              snapshot.width =
                source instanceof HTMLImageElement ? source.naturalWidth : source.width;
              snapshot.height =
                source instanceof HTMLImageElement ? source.naturalHeight : source.height;
              const ctx = snapshot.getContext("2d");
              if (ctx && snapshot.width && snapshot.height) {
                try {
                  ctx.drawImage(source, 0, 0);
                  setHasFrame(true);
                } catch {
                  setHasFrame(false);
                }
              }
            }
          }
          wasLive.current = next === "streaming";
          setStatus(next);
          setDetail(reason);
        },
        onScreen: setScreen,
        onMjpegFallback: setMjpeg,
        onInputConnected: setInputReady,
        onUnauthorized: () => {
          setStatus("error");
          setHasFrame(false);
          wasLive.current = false;
          setDetail("Reconnect to Tot to view this simulator.");
        },
      },
    );
    stream.current = client;
    client.start();
    return () => {
      screenshotEndpoint.current = null;
      captureRequest.current?.abort();
      if (moveFrame.current !== null) cancelAnimationFrame(moveFrame.current);
      moveFrame.current = null;
      if (pointer.current !== null) client.sendTouch("end", point.current.x, point.current.y);
      pointer.current = null;
      for (const key of keys.current.values()) client.sendKey(key, "up");
      keys.current.clear();
      client.stop();
      stream.current = null;
    };
  }, [basePath, hostId, deviceId, retry]);

  useEffect(() => {
    stream.current?.setMjpegImage(mjpeg ? fallback.current : null);
  }, [mjpeg, retry]);

  const live = status === "streaming";
  useEffect(() => {
    const endpoint = screenshotEndpoint.current;
    setStill(undefined);
    if (!endpoint || live) return;
    const controller = new AbortController();
    let url: string | undefined;
    const timer = window.setTimeout(
      () => {
        void captureSimulatorScreen(endpoint, hostId, deviceId, controller.signal)
          .then((blob) => {
            if (!controller.signal.aborted) setStill((url = URL.createObjectURL(blob)));
          })
          .catch(() => {});
      },
      status === "error" ? 0 : 1_500,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [basePath, deviceId, hostId, live, retry]);

  const stale = !live && Boolean(still || hasFrame);
  const interactive = inputReady && live && !hostFailure;
  const sendPendingMove = () => {
    if (moveFrame.current === null) return;
    cancelAnimationFrame(moveFrame.current);
    moveFrame.current = null;
    stream.current?.sendTouch("move", point.current.x, point.current.y);
  };
  const touch = (event: PointerEvent<HTMLDivElement>, phase: "begin" | "move" | "end") => {
    if (
      phase === "begin"
        ? !interactive || !event.isPrimary || event.button !== 0 || pointer.current !== null
        : pointer.current !== event.pointerId
    )
      return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    if (phase === "end") sendPendingMove();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    point.current = {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
    if (phase === "move") {
      // Keep only the newest position between paints. Down, the final move,
      // and up still reach the device in order even for a very short swipe.
      moveFrame.current ??= requestAnimationFrame(sendPendingMove);
      return;
    }
    if (phase === "begin") {
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      pointer.current = event.pointerId;
    } else if (phase === "end") pointer.current = null;
    stream.current?.sendTouch(phase, point.current.x, point.current.y);
  };
  const rotation =
    !screen || screen.width > screen.height
      ? 0
      : screen.orientation === "landscape_left"
        ? 90
        : screen.orientation === "landscape_right"
          ? -90
          : screen.orientation === "portrait_upside_down"
            ? 180
            : 0;
  const sideways = Math.abs(rotation) === 90;
  const ratio = screen
    ? sideways
      ? screen.height / screen.width
      : screen.width / screen.height
    : 9 / 19.5;
  const mediaStyle = {
    width: sideways ? `${100 / ratio}%` : "100%",
    height: sideways ? `${100 * ratio}%` : "100%",
    transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
  };
  const capture = async () => {
    const endpoint = screenshotEndpoint.current;
    if (!endpoint || capturing) return;
    const controller = new AbortController();
    captureRequest.current = controller;
    setCapturing(true);
    setCaptureError(undefined);
    try {
      const png = await captureSimulatorScreen(endpoint, hostId, deviceId, controller.signal);
      if (!controller.signal.aborted)
        onCapture(new File([png], "ios-simulator.png", { type: "image/png" }));
    } catch {
      if (!controller.signal.aborted) setCaptureError("Couldn’t take a screenshot. Try again.");
    } finally {
      if (captureRequest.current === controller) {
        captureRequest.current = null;
        if (!controller.signal.aborted) setCapturing(false);
      }
    }
  };
  return (
    <>
      <div className="grid min-h-0 flex-1 place-items-center overflow-hidden px-4 py-3 [container-type:size]">
        <div
          role="group"
          aria-label={`${name} simulator screen`}
          tabIndex={interactive ? 0 : -1}
          style={{ aspectRatio: ratio, width: `min(100cqw, calc(100cqh * ${ratio}))` }}
          className="relative touch-none overflow-hidden rounded-[clamp(16px,3cqw,28px)] bg-black ring-1 ring-white/15 shadow-xl focus-visible:outline-2 focus-visible:outline-ring"
          onPointerDown={(event) => touch(event, "begin")}
          onPointerMove={(event) => touch(event, "move")}
          onPointerUp={(event) => touch(event, "end")}
          onLostPointerCapture={(event) => {
            if (pointer.current !== event.pointerId) return;
            sendPendingMove();
            pointer.current = null;
            stream.current?.sendTouch("end", point.current.x, point.current.y);
          }}
          onKeyDown={(event) => {
            if (!interactive || event.key === "Tab" || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            event.stopPropagation();
            keys.current.set(event.code, event.nativeEvent);
            stream.current?.sendKey(event.nativeEvent, "down");
          }}
          onKeyUp={(event) => {
            if (keys.current.delete(event.code)) {
              event.preventDefault();
              stream.current?.sendKey(event.nativeEvent, "up");
            }
          }}
          onBlur={() => {
            for (const key of keys.current.values()) stream.current?.sendKey(key, "up");
            keys.current.clear();
          }}
        >
          <canvas
            ref={canvas}
            aria-hidden="true"
            hidden={Boolean(mjpeg)}
            className="absolute top-1/2 left-1/2"
            style={mediaStyle}
          />
          {mjpeg && (
            <img
              ref={fallback}
              src={mjpeg}
              alt=""
              draggable={false}
              className="absolute top-1/2 left-1/2 max-w-none"
              style={mediaStyle}
            />
          )}
          <canvas
            ref={lastFrame}
            aria-hidden="true"
            hidden={!hasFrame || live || Boolean(still)}
            className="absolute top-1/2 left-1/2"
            style={mediaStyle}
          />
          {still && !live && (
            <img
              src={still}
              alt="Last simulator screenshot"
              draggable={false}
              className="absolute inset-0 h-full w-full object-contain"
            />
          )}
          {(!live || hostFailure) && (
            <div
              role="status"
              className={`absolute grid place-content-center gap-2 px-4 text-center text-sm text-white ${stale ? "inset-x-2 bottom-2 rounded-xl bg-black/85 py-2" : "inset-0 bg-black/80"}`}
            >
              <span>
                {hostFailure ||
                  detail ||
                  (status === "error"
                    ? "Simulator screen is unavailable."
                    : hasFrame
                      ? "Reconnecting the screen stream…"
                      : "Waiting for the first simulator frame…")}
                {stale && " Showing the last screen image."}
              </span>
              {(status === "error" || hostFailure) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={hostFailure ? onCheckHost : () => setRetry((value) => value + 1)}
                >
                  {hostFailure ? "Check Mac connection" : "Reconnect"}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 px-2 pb-3">
        <Button
          size="sm"
          variant="outline"
          disabled={!interactive}
          onClick={() => stream.current?.pressButton("home")}
        >
          <SmartphoneIcon /> Home
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!interactive}
          onClick={() => stream.current?.rotate()}
        >
          <RotateCwIcon /> Rotate
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          title="Attach screenshot to chat"
          aria-label="Attach screenshot to chat"
          disabled={capturing}
          onClick={() => void capture()}
        >
          <CameraIcon />
        </Button>
        {captureError && (
          <span role="status" className="text-xs text-muted-foreground">
            {captureError}
          </span>
        )}
      </div>
    </>
  );
}
