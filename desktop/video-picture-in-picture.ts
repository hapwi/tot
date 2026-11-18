import type { WebContents, WebFrameMain } from "electron";

type VideoSession = { frame: WebFrameMain; frameWatch?: ReturnType<typeof setInterval> };

// These functions run in the browser guest. Only the winning frame receives the
// user gesture from the browser menu.
function playingVideo() {
  if (!document.pictureInPictureEnabled) return null;
  let best: HTMLVideoElement | null = null;
  let area = 0;
  for (const video of document.querySelectorAll("video")) {
    if (video.paused || video.ended || !video.videoWidth || video.disablePictureInPicture) continue;
    const bounds = video.getBoundingClientRect();
    const size = Math.max(1, bounds.width * bounds.height);
    if (size <= area) continue;
    best = video;
    area = size;
  }
  return best && { video: best, area };
}

const findVideo = `(${playingVideo})()?.area ?? 0`;
const openVideo = `(${async (select: typeof playingVideo) => {
  if (document.pictureInPictureElement) return true;
  const player = select();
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

  return async (canOpen: () => boolean) => {
    if (busy || contents.isDestroyed()) return;
    busy = true;
    try {
      if (session) {
        const current = session;
        if (!current.frame.isDestroyed()) await current.frame.executeJavaScript(closeVideo);
        clear(current);
        return;
      }

      const page = navigation;
      const candidates = await Promise.all(
        contents.mainFrame.framesInSubtree.map(async (frame) => {
          const area = frame.isDestroyed()
            ? 0
            : await frame.executeJavaScript(findVideo).catch(() => 0);
          return { frame, area: typeof area === "number" && Number.isFinite(area) ? area : 0 };
        }),
      );
      if (contents.isDestroyed() || navigation !== page || !canOpen()) return;
      const best = candidates
        .filter(({ area, frame }) => area > 0 && !frame.isDestroyed())
        .sort((left, right) => right.area - left.area)[0];
      if (!best)
        throw new Error("Start playing a video that supports picture-in-picture, then try again.");

      const { frame } = best;
      const opened = await frame.executeJavaScript(openVideo, true).catch(() => false);
      if (contents.isDestroyed() || navigation !== page) return;
      if (opened !== true || frame.isDestroyed())
        throw new Error("The video could not open in picture-in-picture.");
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
    } finally {
      busy = false;
    }
  };
}
