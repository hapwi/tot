import {
  BaseWindow,
  screen,
  type BrowserWindow,
  type Rectangle,
  type WebContentsView,
} from "electron";

export function floatingVideoBounds(area: Rectangle, videoRatio: number): Rectangle {
  const margin = 16;
  const ratio = Math.min(2, Math.max(0.52, videoRatio > 0 ? videoRatio : 1));
  const height = Math.max(
    1,
    Math.floor(
      Math.min(
        ratio < 1 ? 584 : 340,
        area.height - margin * 2 - 30,
        (area.width - margin * 2) / ratio,
      ),
    ),
  );
  const width = Math.round(height * ratio);
  return {
    width,
    height,
    x: area.x + area.width - width - margin,
    y: area.y + area.height - height - margin,
  };
}

/** Reparent the live guest. The browser keeps its player, audio and feed input. */
export function floatVideoFeed(
  owner: BrowserWindow,
  guest: WebContentsView,
  ratio: number,
  returnGuest: () => void,
) {
  const area = screen.getDisplayMatching(owner.getBounds()).workArea;
  const { width, height, x, y } = floatingVideoBounds(area, ratio);
  const player = new BaseWindow({
    title: "Video",
    x,
    y,
    width,
    height,
    useContentSize: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    backgroundColor: "#171717",
  });
  const layout = () => {
    const [width, height] = player.getContentSize();
    guest.setBounds({ x: 0, y: 0, width, height });
  };
  try {
    // Content height excludes the real title bar, which must also fit on screen.
    const outer = player.getBounds();
    player.setPosition(
      area.x + area.width - outer.width - 16,
      area.y + area.height - outer.height - 16,
    );
    layout();
    player.contentView.addChildView(guest);
  } catch (error) {
    player.close();
    throw error;
  }
  player.on("resize", layout);
  player.on("close", () => {
    player.contentView.removeChildView(guest);
    returnGuest();
  });
  return player;
}
