self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data?.json() ?? {}; } catch { /* Always show a visible notification. */ }
  event.waitUntil(self.registration.showNotification('Tot', {
    body: typeof payload.body === 'string' ? payload.body : 'Project work changed. Open Tot to review it.',
    icon: '/assets/pwa/tot-v2-192.png',
    badge: '/assets/pwa/tot-v2-192.png',
    tag: typeof payload.tag === 'string' ? payload.tag : 'tot-work',
    data: { url: notificationUrl(payload.url) },
  }));
});

function notificationUrl(value: string|URL            ) {
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin === self.location.origin && url.pathname === '/') return url.href;
  } catch { /* Fall back to the authenticated Tot conversation. */ }
  return `${self.location.origin}/`;
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = notificationUrl(event.notification.data?.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = windows.find((client: { url: string|URL; })                       => new URL(client.url).origin === self.location.origin && new URL(client.url).pathname === '/');
    if (client) {
      // Keep the live conversation and unsent composer draft intact.
      client.postMessage({ type: 'tot-push-open', url });
      await client.focus();
    } else await self.clients.openWindow(url);
  })());
});
