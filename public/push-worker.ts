/// <reference lib="webworker" />
import type { JsonObject } from "../src/shared/json.ts";
const pushScope = self as unknown as ServiceWorkerGlobalScope;
pushScope.addEventListener("push", (event) => {
  let payload: JsonObject = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    /* Always show a visible notification. */
  }
  event.waitUntil(
    pushScope.registration.showNotification("Tot", {
      body:
        typeof payload.body === "string"
          ? payload.body
          : "Project work changed. Open Tot to review it.",
      icon: "/assets/pwa/tot-v3-192.png",
      badge: "/assets/pwa/tot-v3-192.png",
      tag: typeof payload.tag === "string" ? payload.tag : "tot-work",
      data: { url: notificationUrl(payload.url) },
    }),
  );
});

function notificationUrl(value: unknown) {
  try {
    const url = new URL(typeof value === "string" ? value : "/", pushScope.location.origin);
    if (url.origin === pushScope.location.origin && url.pathname === "/") return url.href;
  } catch {
    /* Fall back to the authenticated Tot conversation. */
  }
  return `${pushScope.location.origin}/`;
}

pushScope.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = notificationUrl(event.notification.data?.url);
  event.waitUntil(
    (async () => {
      const windows = await pushScope.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const client = windows.find(
        (client) =>
          new URL(client.url).origin === pushScope.location.origin &&
          new URL(client.url).pathname === "/",
      );
      if (client) {
        // Keep the live conversation and unsent composer draft intact.
        client.postMessage({ type: "tot-push-open", url });
        await client.focus();
      } else await pushScope.clients.openWindow(url);
    })(),
  );
});
