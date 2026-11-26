import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  createDeviceStreamClient,
  type DeviceScreenSize,
  type DeviceStreamClient,
  type DeviceStreamStatus,
} from "../../../../backend/packages/client-runtime/src/device/stream";
import { Button } from "@/components/ui/button";
import { CameraIcon, SmartphoneIcon, RotateCwIcon } from "@/components/icons";

export function SimulatorDisplay({
  hostId,
  deviceId,
  name,
  basePath,
  onCapture,
}: {
  hostId: string;
  deviceId: string;
  name: string;
  basePath: string;
  onCapture: (file: File) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const fallback = useRef<HTMLImageElement>(null);
  const stream = useRef<DeviceStreamClient | null>(null);
  const pointer = useRef<number | null>(null);
  const point = useRef({ x: 0.5, y: 0.5 });
  const keys = useRef(new Map<string, KeyboardEvent>());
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
    const httpBase = endpoint.href;
    endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
    setStatus("connecting");
    setDetail(undefined);
    setMjpeg(undefined);
    setInputReady(false);
    const client = createDeviceStreamClient(
      {
        platform: "ios",
        deviceId,
        access: { httpBase, wsBase: endpoint.href, query: { hostId }, credentials: true },
      },
      canvas.current,
      {
        onStatus: (next, reason) => {
          setStatus(next);
          setDetail(reason);
        },
        onScreen: setScreen,
        onMjpegFallback: setMjpeg,
        onInputConnected: setInputReady,
        onUnauthorized: () => {
          setStatus("error");
          setDetail("Reconnect to Tot to view this simulator.");
        },
      },
    );
    stream.current = client;
    client.start();
    return () => {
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

  const touch = (event: PointerEvent<HTMLDivElement>, phase: "begin" | "move" | "end") => {
    if (
      phase === "begin"
        ? !inputReady || !event.isPrimary || event.button !== 0 || pointer.current !== null
        : pointer.current !== event.pointerId
    )
      return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    point.current = {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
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
  const capture = () => {
    const image = mjpeg ? fallback.current : canvas.current;
    if (!image) return;
    const width = "naturalWidth" in image ? image.naturalWidth : image.width;
    const height = "naturalHeight" in image ? image.naturalHeight : image.height;
    if (!width || !height) return;
    const output = document.createElement("canvas");
    output.width = sideways ? height : width;
    output.height = sideways ? width : height;
    const context = output.getContext("2d");
    if (!context) return;
    context.translate(output.width / 2, output.height / 2);
    context.rotate((rotation * Math.PI) / 180);
    context.drawImage(image, -width / 2, -height / 2);
    output.toBlob((blob) => {
      if (blob) onCapture(new File([blob], "ios-simulator.png", { type: "image/png" }));
    });
  };
  return (
    <>
      <div className="grid min-h-0 flex-1 place-items-center overflow-hidden px-4 py-3 [container-type:size]">
        <div
          role="group"
          aria-label={`${name} simulator screen`}
          tabIndex={inputReady ? 0 : -1}
          style={{ aspectRatio: ratio, width: `min(100cqw, calc(100cqh * ${ratio}))` }}
          className="relative touch-none overflow-hidden rounded-[clamp(16px,3cqw,28px)] bg-black ring-1 ring-white/15 shadow-xl focus-visible:outline-2 focus-visible:outline-ring"
          onPointerDown={(event) => touch(event, "begin")}
          onPointerMove={(event) => touch(event, "move")}
          onPointerUp={(event) => touch(event, "end")}
          onLostPointerCapture={(event) => {
            if (pointer.current !== event.pointerId) return;
            pointer.current = null;
            stream.current?.sendTouch("end", point.current.x, point.current.y);
          }}
          onKeyDown={(event) => {
            if (!inputReady || event.key === "Tab" || event.metaKey || event.ctrlKey) return;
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
          {status !== "streaming" && (
            <div
              role="status"
              className="absolute inset-0 grid place-content-center gap-2 bg-black/80 px-4 text-center text-sm text-white"
            >
              <span>
                {status === "error"
                  ? detail || "Simulator screen is unavailable."
                  : "Connecting to the screen…"}
              </span>
              {status === "error" && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setRetry((value) => value + 1)}
                >
                  Reconnect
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
          disabled={!inputReady}
          onClick={() => stream.current?.pressButton("home")}
        >
          <SmartphoneIcon /> Home
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!inputReady}
          onClick={() => stream.current?.rotate()}
        >
          <RotateCwIcon /> Rotate
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          title="Attach screenshot to chat"
          aria-label="Attach screenshot to chat"
          disabled={status !== "streaming"}
          onClick={capture}
        >
          <CameraIcon />
        </Button>
      </div>
    </>
  );
}
