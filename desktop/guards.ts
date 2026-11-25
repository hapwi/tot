import type { IpcMainInvokeEvent, Rectangle } from "electron";
import { normalizeBrowserUrl } from "./browser-address.ts";
export function serviceOrigin(value: string | URL) {
  const url = new URL(value);
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    ) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Use one exact HTTPS Tot service origin, or loopback HTTP, without credentials, a path, query or fragment.",
    );
  return url.origin;
}
export function browserUrl(value: unknown, blockedOrigin?: string) {
  if (value === "about:blank") return value;
  if (typeof value !== "string" || value.length > 8192)
    throw new Error("Enter an HTTP or HTTPS preview URL.");
  const url = new URL(normalizeBrowserUrl(value));
  const localHosts = ["127.0.0.1", "localhost", "[::1]"];
  const blocked = blockedOrigin ? new URL(blockedOrigin) : null;
  if (
    blocked &&
    (url.origin === blocked.origin ||
      (localHosts.includes(blocked.hostname) &&
        localHosts.includes(url.hostname) &&
        url.port === blocked.port))
  )
    throw new Error("The Tot app cannot be opened inside its own browser. Choose another address.");
  return url.href;
}
type SenderFrame = Pick<NonNullable<IpcMainInvokeEvent["senderFrame"]>, "url">;
export function trustedSender(
  event: { sender: object; senderFrame: SenderFrame | null },
  webContents: { mainFrame: SenderFrame },
  origin: string,
) {
  if (
    !event.senderFrame ||
    event.sender !== webContents ||
    event.senderFrame !== webContents.mainFrame ||
    new URL(event.senderFrame.url).origin !== origin
  )
    throw new Error("Desktop controls are only available to the trusted Tot app frame.");
}
export function previewBounds(
  input: Partial<Rectangle> | null | undefined,
  size: readonly number[],
  zoom = 1,
  rounding: "nearest" | "inside" = "nearest",
) {
  const { x, y, width, height } = input ?? {};
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    ![x, y, width, height, zoom].every(Number.isFinite) ||
    width < 0 ||
    height < 0 ||
    zoom <= 0
  )
    throw new Error("Invalid browser viewport.");
  const roundStart = rounding === "inside" ? Math.ceil : Math.round;
  const left = Math.max(0, Math.min(size[0], roundStart(x * zoom)));
  const top = Math.max(0, Math.min(size[1], roundStart(y * zoom)));
  // Match the visible CSS frame: rounding the origin and extent independently can
  // put the native guest outside the frame after zooming.
  const right = rounding === "inside" ? Math.floor((x + width) * zoom) : left + Math.round(width * zoom);
  const bottom = rounding === "inside" ? Math.floor((y + height) * zoom) : top + Math.round(height * zoom);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(size[0], right) - left),
    height: Math.max(0, Math.min(size[1], bottom) - top),
  };
}
