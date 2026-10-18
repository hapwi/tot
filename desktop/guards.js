const httpProtocols = new Set(['http:', 'https:']);
export function serviceOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('The desktop shell requires an exact loopback Tot service origin.');
  return url.origin;
}
export function browserUrl(value, blockedOrigin) {
  if (typeof value !== 'string' || value.length > 8192) throw new Error('Enter an HTTP or HTTPS preview URL.');
  const url = new URL(value.includes('://') ? value : `http://${value}`);
  if (!httpProtocols.has(url.protocol) || url.username || url.password || (blockedOrigin && (url.origin === blockedOrigin || (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.port === new URL(blockedOrigin).port)))) throw new Error('Use an HTTP(S) project preview, without credentials. The Tot shell cannot be embedded.');
  return url.href;
}
export function trustedSender(event, webContents, origin) {
  if (event.sender !== webContents || event.senderFrame !== webContents.mainFrame || new URL(event.senderFrame.url).origin !== origin) throw new Error('Desktop controls are only available to the trusted Tot app frame.');
}
export function previewBounds(input, size, zoom = 1) {
  const { x, y, width, height } = input ?? {};
  if (![x, y, width, height, zoom].every(Number.isFinite) || width < 0 || height < 0 || zoom <= 0) throw new Error('Invalid browser viewport.');
  const left = Math.max(0, Math.min(size[0], Math.round(x * zoom)));
  const top = Math.max(0, Math.min(size[1], Math.round(y * zoom)));
  return { x: left, y: top, width: Math.max(0, Math.min(size[0] - left, Math.round(width * zoom))), height: Math.max(0, Math.min(size[1] - top, Math.round(height * zoom))) };
}
