import type { IpcMainInvokeEvent, Rectangle } from "electron";
const httpProtocols = new Set(["http:", "https:"]);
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
  const url = new URL(value.includes("://") ? value : `http://${value}`);
  const host = url.hostname.replace(/\.$/, "");
  if (
    blockedOrigin?.startsWith("https:") &&
    (host === "localhost" ||
      host.endsWith(".localhost") ||
      host.startsWith("127.") ||
      /^\[::ffff:7f[0-9a-f]{2}:/.test(host) ||
      ["[::1]", "0.0.0.0", "[::]"].includes(host))
  )
    throw new Error(
      "This app connects to a remote Tot host. Its loopback previews are unavailable here. Enter an already reachable authorized private preview URL. No ports are forwarded.",
    );
  if (
    !httpProtocols.has(url.protocol) ||
    url.username ||
    url.password ||
    (blockedOrigin &&
      (url.origin === blockedOrigin ||
        (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
          url.port === new URL(blockedOrigin).port)))
  )
    throw new Error(
      "Use an HTTP(S) project preview, without credentials. The Tot shell cannot be embedded.",
    );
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
  const left = Math.max(0, Math.min(size[0], Math.round(x * zoom)));
  const top = Math.max(0, Math.min(size[1], Math.round(y * zoom)));
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(size[0] - left, Math.round(width * zoom))),
    height: Math.max(0, Math.min(size[1] - top, Math.round(height * zoom))),
  };
}
