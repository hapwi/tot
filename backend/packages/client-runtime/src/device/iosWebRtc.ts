// @effect-diagnostics globalFetch:off globalTimers:off - The WebView owns the WebRTC transport without an Effect runtime.
// Adapted from the MIT-licensed T3 Code device stream's iOS WebRTC path
// (/packages/client-runtime/src/device/stream.ts, revision 6db795afd7).
// The Tot viewer uses HTTP fallback when a local or SSH peer cannot connect.

interface IosWebRtcOptions {
  readonly url: (action: "offer" | "close") => string;
  readonly credentials: RequestCredentials;
  readonly onFrame: (video: HTMLVideoElement) => void;
  readonly onUnavailable: () => void;
  readonly onUnauthorized: () => void;
}

const FIRST_FRAME_MS = 4_000;
const STALL_MS = 12_000;
const ICE_WAIT_MS = 800;

export function startIosWebRtc(options: IosWebRtcOptions): (() => void) | null {
  if (typeof RTCPeerConnection === "undefined" || typeof document === "undefined") return null;
  const video = document.createElement("video");
  if (typeof video.requestVideoFrameCallback !== "function") return null;
  let connection: RTCPeerConnection;
  try {
    connection = new RTCPeerConnection();
  } catch {
    return null;
  }
  const sessionId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const controller = new AbortController();
  let offered = false;
  let stopped = false;
  let frame: number | undefined;
  let releaseIceWait: (() => void) | undefined;
  let lastFrame: number | undefined;
  const firstFrameTimer = setTimeout(unavailable, FIRST_FRAME_MS);
  let watchdog: ReturnType<typeof setInterval> | undefined;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(firstFrameTimer);
    clearInterval(watchdog);
    releaseIceWait?.();
    controller.abort();
    connection.close();
    if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    video.srcObject = null;
    video.remove();
    if (offered) {
      void fetch(options.url("close"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: options.credentials,
        body: JSON.stringify({ sessionId }),
        keepalive: true,
      }).catch(() => {});
    }
  }

  function unavailable() {
    if (stopped) return;
    stop();
    options.onUnavailable();
  }

  const present = () => {
    if (stopped) return;
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      clearTimeout(firstFrameTimer);
      lastFrame = performance.now();
      watchdog ??= setInterval(() => {
        if (lastFrame !== undefined && performance.now() - lastFrame > STALL_MS) unavailable();
      }, 1_000);
      options.onFrame(video);
    }
    if (!stopped) frame = video.requestVideoFrameCallback(present);
  };

  video.muted = true;
  video.playsInline = true;
  video.setAttribute("aria-hidden", "true");
  video.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.append(video);
  connection.addEventListener("track", (event) => {
    video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    void video.play().catch(unavailable);
    if (frame === undefined) frame = video.requestVideoFrameCallback(present);
  });
  connection.addEventListener("connectionstatechange", () => {
    if (connection.connectionState === "failed") unavailable();
  });

  void (async () => {
    const transceiver = connection.addTransceiver("video", { direction: "recvonly" });
    const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs ?? [];
    const h264 = codecs.filter((codec) => codec.mimeType.toLowerCase() === "video/h264");
    if (h264.length) transceiver.setCodecPreferences?.(h264);
    await connection.setLocalDescription(await connection.createOffer());
    if (stopped) return;
    if (connection.iceGatheringState !== "complete") {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          connection.removeEventListener("icegatheringstatechange", check);
          releaseIceWait = undefined;
          resolve();
        };
        const check = () => { if (connection.iceGatheringState === "complete") done(); };
        const timer = setTimeout(done, ICE_WAIT_MS);
        releaseIceWait = done;
        connection.addEventListener("icegatheringstatechange", check);
      });
    }
    const sdp = connection.localDescription?.sdp;
    if (stopped) return;
    if (!sdp) return unavailable();
    offered = true;
    const response = await fetch(options.url("offer"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: options.credentials,
      body: JSON.stringify({ type: "offer", sdp, sessionId, codec: "h264" }),
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) {
      if (stopped) return;
      stop();
      options.onUnauthorized();
      return;
    }
    if (!response.ok) return unavailable();
    const answer = await response.json();
    if (stopped) return;
    if (answer?.type !== "answer" || typeof answer.sdp !== "string") return unavailable();
    await connection.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  })().catch(unavailable);
  return stop;
}
