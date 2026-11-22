import type { WebContents, WebFrameMain } from "electron";

type VideoSession = { frame: WebFrameMain; frameWatch?: ReturnType<typeof setInterval> };
export type VideoPictureInPictureResult = "opened" | "closed" | "unavailable" | "blocked";

// These functions run in the browser guest. Only the winning frame receives the
// user gesture from the browser menu.
function playingVideo(nativeOnly = false) {
  if (nativeOnly && !document.pictureInPictureEnabled) return null;
  let best: HTMLVideoElement | null = null;
  let area = 0;
  for (const video of document.querySelectorAll("video")) {
    if (
      video.paused ||
      video.ended ||
      !video.videoWidth ||
      !video.videoHeight ||
      (nativeOnly && video.disablePictureInPicture)
    )
      continue;
    const bounds = video.getBoundingClientRect();
    const size =
      Math.max(0, Math.min(innerWidth, bounds.right) - Math.max(0, bounds.left)) *
      Math.max(0, Math.min(innerHeight, bounds.bottom) - Math.max(0, bounds.top));
    if (size <= area) continue;
    best = video;
    area = size;
  }
  return best && { video: best, area, ratio: best.videoWidth / best.videoHeight };
}

const findVideo = `(() => { const player = (${playingVideo})(); return player && { area: player.area, ratio: player.ratio }; })()`;
const openVideo = `(${async (select: typeof playingVideo) => {
  if (document.pictureInPictureElement) return true;
  const player = select(true);
  if (!player) return false;
  await player.video.requestPictureInPicture();
  return true;
}})(${playingVideo})`;
const closeVideo = `document.pictureInPictureElement && document.exitPictureInPicture()`;
const waitForClose = `new Promise(resolve => {
  const video = document.pictureInPictureElement;
  if (!video) resolve();
  else video.addEventListener("leavepictureinpicture", () => resolve(), { once: true });
})`;

export function videoPictureInPicture(contents: WebContents, onChange: (active: boolean) => void) {
  let session: VideoSession | undefined;
  let busy = false;
  let navigation = 0;

  const clear = (expected = session) => {
    if (!expected || session !== expected) return;
    clearInterval(expected.frameWatch);
    session = undefined;
    onChange(false);
  };
  contents.on("did-start-navigation", (event) => {
    if (event.isSameDocument) return;
    if (event.isMainFrame) navigation++;
  });
  contents.on("did-frame-navigate", (_event, _url, _code, _status, main, processId, routingId) => {
    const frame = session?.frame;
    if (
      main ||
      (frame &&
        (frame.isDestroyed() || (frame.processId === processId && frame.routingId === routingId)))
    )
      clear();
  });
  contents.on("render-process-gone", () => {
    navigation++;
    clear();
  });
  contents.once("destroyed", () => {
    clearInterval(session?.frameWatch);
    session = undefined;
  });

  return async (
    canOpen: () => boolean,
    float?: (ratio: number) => Promise<boolean>,
    preferFeed = false,
  ): Promise<VideoPictureInPictureResult | undefined> => {
    if (busy || contents.isDestroyed()) return;
    busy = true;
    try {
      if (session) {
        const current = session;
        if (!current.frame.isDestroyed())
          await current.frame.executeJavaScript(closeVideo).catch(() => {});
        clear(current);
        return "closed";
      }

      const page = navigation;
      const candidates = await Promise.all(
        contents.mainFrame.framesInSubtree.map(async (frame) => {
          const video: { area?: unknown; ratio?: unknown } | null = frame.isDestroyed()
            ? null
            : ((await frame.executeJavaScript(findVideo).catch(() => null)) as {
                area: number;
                ratio: number;
              } | null);
          return {
            frame,
            area: typeof video?.area === "number" && Number.isFinite(video.area) ? video.area : 0,
            ratio:
              typeof video?.ratio === "number" && Number.isFinite(video.ratio) ? video.ratio : 1,
          };
        }),
      );
      if (contents.isDestroyed() || navigation !== page || !canOpen()) return;
      const best = candidates
        .filter(({ area, frame }) => area > 0 && !frame.isDestroyed())
        .sort((left, right) => right.area - left.area)[0];
      if (!best) return "unavailable";
      if (float && (preferFeed || best.ratio < 0.9)) {
        const opened = await float(best.ratio).catch(() => false);
        if (opened) return "opened";
        if (preferFeed) return "blocked";
      }

      const { frame } = best;
      const opened = await frame.executeJavaScript(openVideo, true).catch(() => false);
      if (contents.isDestroyed() || navigation !== page) return;
      if (opened !== true || frame.isDestroyed()) return "blocked";
      const current: VideoSession = { frame };
      // Removing an iframe can destroy its execution context before it reports
      // the video leaving PiP. Watch the native frame only while it owns PiP.
      if (frame.parent) {
        current.frameWatch = setInterval(() => {
          if (frame.isDestroyed()) clear(current);
        }, 500);
      }
      session = current;
      onChange(true);
      void frame.executeJavaScript(waitForClose).then(
        () => clear(current),
        () => clear(current),
      );
      return "opened";
    } finally {
      busy = false;
    }
  };
}
