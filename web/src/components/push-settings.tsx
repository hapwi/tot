import { useState } from "react";
import { post } from "@/lib/api";
import { loadSetting, PUSH_SUBSCRIPTION, settingsSources, useSetting } from "@/lib/settings-data";
import { currentMachine } from "@/lib/machines";
import { SettingsRow } from "@/components/settings-layout";
import { Switch } from "@/components/ui/switch";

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
  if (homeScreen) return "Add Tot to your Home Screen first.";
  if (!supported()) return "Not available here. Use a browser.";
  if (!status) return "Checking…";
  if (!status.configured) return "Not set up on this host.";
  return enabled ? "On for this device." : "Off for this device.";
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
  const [error, setError] = useState<string | null>(null);
  const status = useSetting<PushStatus>(settingsSources.push, (e) => setError(e.message)) ?? null;
  const subscription = useSetting<PushSubscription | null>(PUSH_SUBSCRIPTION) ?? null;
  const [busy, setBusy] = useState(false);
  const homeScreen = homeScreenRequired();
  const enabled = Boolean(
    subscription && status?.subscriptions.some((row) => row.endpoint === subscription.endpoint),
  );

  async function refresh() {
    await Promise.all([loadSetting(settingsSources.push), loadSetting(PUSH_SUBSCRIPTION)]);
  }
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
    <SettingsRow
      title={<label htmlFor="push-notifications">Notifications</label>}
      description={
        <>
          <span role="status">{statusText(homeScreen, status, enabled)}</span>
          {error && (
            <span role="alert" className="block text-destructive">
              {error}
            </span>
          )}
        </>
      }
      control={
        <Switch
          id="push-notifications"
          checked={Boolean(subscription)}
          disabled={busy || !canManage || (!subscription && unavailable)}
          onCheckedChange={() => void (subscription ? disable() : enable())}
        />
      }
    />
  );
}
