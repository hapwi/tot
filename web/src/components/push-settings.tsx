import { useEffect, useState } from "react";
import { getJson, post } from "@/lib/api";
import { currentMachine } from "@/lib/machines";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldTitle } from "@/components/ui/field";

type PushStatus = {
  configured: boolean;
  publicKey: string | null;
  subscriptions: { id: string; endpoint: string }[];
};
const supported = () =>
  window.isSecureContext &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

/** iOS delivers Web Push only to a Home Screen web app. */
function homeScreenRequired() {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return (
    ios &&
    !matchMedia("(display-mode: standalone)").matches &&
    !(navigator as Navigator & { standalone?: boolean }).standalone
  );
}

function statusText(homeScreen: boolean, status: PushStatus | null, enabled: boolean) {
  if (homeScreen) return "On iPhone or iPad, add Tot to your Home Screen and open it there first.";
  if (!supported())
    return "Use a browser with Web Push over HTTPS. Desktop app notifications are not included.";
  if (!status) return "Checking notification setup…";
  if (!status.configured) return "Push is not configured on this Tot host.";
  return enabled ? "Enabled on this device." : "Off on this device.";
}

/** Registers the worker and reuses or creates this device's subscription. */
async function deviceSubscription(publicKey: string) {
  await navigator.serviceWorker.register("/push-worker.js", {
    scope: "/",
    updateViaCache: "none",
  });
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("The notification worker did not become ready. Try again.")),
        15000,
      ),
    ),
  ]);
  const existing = await registration.pushManager.getSubscription();
  if (existing) return { subscription: existing, created: false };
  const value = publicKey.replace(/-/g, "+").replace(/_/g, "/");
  const key = Uint8Array.from(
    atob(value.padEnd(Math.ceil(value.length / 4) * 4, "=")),
    (character) => character.charCodeAt(0),
  );
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  return { subscription, created: true };
}

export function PushSettings() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const homeScreen = homeScreenRequired();
  const enabled = Boolean(
    subscription && status?.subscriptions.some((row) => row.endpoint === subscription.endpoint),
  );

  async function refresh() {
    const status = await getJson<PushStatus>("/api/push");
    setStatus(status);
    const registration = supported() ? await navigator.serviceWorker.getRegistration("/") : null;
    setSubscription((await registration?.pushManager.getSubscription()) ?? null);
  }
  useEffect(() => {
    void refresh().catch((error) => setError(error.message));
  }, []);

  async function enable() {
    if (!status?.publicKey || !supported()) return;
    setBusy(true);
    setError(null);
    let created: PushSubscription | null = null;
    try {
      // Keep permission inside the button's user gesture, before any network await.
      const permission = await Notification.requestPermission();
      if (permission !== "granted")
        throw new Error("Notifications were not allowed. You can change this in browser settings.");
      const device = await deviceSubscription(status.publicKey);
      if (device.created) created = device.subscription;
      await post("/api/push/subscribe", { subscription: device.subscription.toJSON() });
      await refresh();
    } catch (error) {
      if (created) await created.unsubscribe().catch(() => {});
      setError(error instanceof Error ? error.message : "Notifications could not be enabled.");
    } finally {
      setBusy(false);
    }
  }
  async function disable() {
    if (!subscription) return;
    setBusy(true);
    setError(null);
    try {
      await post("/api/push/unsubscribe", { endpoint: subscription.endpoint });
      if (!(await subscription.unsubscribe()))
        throw new Error(
          "Host delivery is disabled. Remove the remaining subscription in browser settings.",
        );
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Notifications could not be disabled.");
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  const canManage = !currentMachine() || currentMachine()?.scopes.includes("settings:write");
  const unavailable = !status?.configured || !supported() || homeScreen;
  return (
    <Field>
      <FieldTitle>Notifications on this device</FieldTitle>
      <FieldDescription>
        Project work finishing, errors, and requests for input. Notification text keeps your chat
        and project details private.
      </FieldDescription>
      <p role="status" className="text-xs text-muted-foreground">
        {statusText(homeScreen, status, enabled)}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !canManage || (!subscription && unavailable)}
          onClick={() => void (subscription ? disable() : enable())}
        >
          {busy ? "Updating…" : subscription ? "Disable notifications" : "Enable notifications"}
        </Button>
      </div>
    </Field>
  );
}
