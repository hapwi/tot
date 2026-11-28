import type { ServiceScreenState } from "./types.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const bridge = window.totServiceScreen;

// Installer stage records (src/shared/host-update.ts) are written for diagnostics; show short labels.
const updateStages: Record<string, string> = {
  "Verifying and staging the bundled Tot backend before stopping the host.": "Preparing the update",
  "Saving conversation state and checking active work before updating the host.":
    "Saving your work",
  "Installing and waiting for the matching Tot backend to become ready.": "Installing the update",
  "Starting the Tot host and verifying its version and conversation identity.": "Starting Tot",
  "Tot host verified. Reconnecting the interface…": "Starting Tot",
  "The update did not finish. Restoring the previous host.": "Restoring the previous version",
  "Installing the update": "Installing the update",
  "Restarting your Tot host": "Restarting your Tot host",
  "Waiting for the updated host": "Waiting for the updated host",
  "Restoring your conversation": "Restoring your conversation",
};

const showProgress = (label: string, percent?: number) => {
  const bar = element("bar");
  const measured = typeof percent === "number" && Number.isFinite(percent);
  bar.dataset.mode = measured ? "determinate" : "indeterminate";
  element("fill").style.width = measured ? `${Math.max(0, Math.min(100, percent))}%` : "";
  if (measured) {
    const value = String(Math.round(Math.max(0, Math.min(100, percent))));
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", value);
    bar.setAttribute("aria-valuetext", `${label}, ${value}%`);
  } else {
    for (const name of ["aria-valuemin", "aria-valuemax", "aria-valuenow"])
      bar.removeAttribute(name);
    bar.setAttribute("aria-valuetext", label);
  }
  const stageLabel = element("stage-label");
  if (stageLabel.textContent !== label) stageLabel.textContent = label;
};

const render = (state: ServiceScreenState) => {
  const address = new URL(state.origin);
  const local = address.protocol === "http:";
  const tailscale = address.hostname.endsWith(".ts.net");
  const failed = !state.updating && Boolean(state.updateRecovery || state.error || !state.checking);
  let title: string;
  let hint: string;
  if (state.updating) {
    const stage =
      state.detail && Object.hasOwn(updateStages, state.detail)
        ? updateStages[state.detail]
        : "Getting ready";
    title = "Updating Tot";
    hint =
      stage === "Restoring the previous version"
        ? "The update didn’t finish, so Tot is going back to the version you had."
        : stage === "Restoring your conversation"
          ? "Your host is ready. Tot is syncing chat and restoring your place."
          : "Tot will reopen when your conversation is ready.";
    showProgress(stage, state.progress);
  } else if (state.updateRecovery === "conversation") {
    title = "Your conversation is taking longer";
    hint = "The host is back. You can keep waiting, retry, or open Tot now.";
  } else if (state.updateRecovery === "host") {
    title = "The update is taking longer";
    hint = "Tot is still checking whether your host finished restarting.";
  } else if (failed) {
    title = local ? "Tot isn’t responding" : "Can’t reach your Tot host";
    hint = local
      ? "Tot on this computer hasn’t answered yet. We’ll keep trying automatically."
      : tailscale
        ? "Check that Tailscale is connected and your Tot host is online. We’ll keep trying automatically."
        : "Check your connection and make sure your Tot host is online. We’ll keep trying automatically.";
  } else {
    title = "Connecting to Tot";
    hint = local
      ? "Starting Tot on this computer. It will open as soon as it’s ready."
      : tailscale
        ? "Reaching your Tot host over Tailscale."
        : "Reaching your Tot host.";
    showProgress("Checking connection");
  }
  document.title = title;
  element("title").textContent = title;
  element("hint").textContent = hint;
  element("screen").classList.toggle("busy", !failed);
  element("progress").hidden = failed;
  element("recovery").hidden = !failed;
  element("status").textContent =
    state.updateRecovery === "conversation"
      ? "Waiting for chat to finish syncing…"
      : state.updateRecovery === "host"
        ? "Trying to reconnect automatically…"
        : state.checking
          ? "Checking again…"
          : "Couldn’t connect. Trying again shortly.";
  const retry = element<HTMLButtonElement>("retry");
  retry.disabled = !failed || state.checking;
  retry.textContent = state.checking ? "Checking…" : "Try again";
  const needsHost = state.updateRecovery !== "conversation";
  retry.classList.toggle("primary", !state.canOpenTailscale || !needsHost);
  element<HTMLButtonElement>("change").disabled = !failed || !needsHost;
  element("change").hidden = !needsHost;
  element("tailscale").hidden = !failed || !needsHost || !state.canOpenTailscale;
  element("open-app").hidden = !state.canOpenApp;
  element("details").hidden = !failed || !needsHost;
  element("error").textContent =
    failed && needsHost
      ? [`Address: ${address.host}`, state.error].filter(Boolean).join("\n\n")
      : "";
};
let pushed = false;
bridge.subscribe((state) => {
  pushed = true;
  render(state);
});
void bridge.read().then((state) => {
  if (!pushed) render(state);
});
const act = async (action: "retry" | "change" | "tailscale" | "open-app") => {
  try {
    await bridge.action(action);
  } catch {
    element("status").textContent = "That action couldn’t open. Please try again.";
  }
};
element("retry").addEventListener("click", () => void act("retry"));
element("change").addEventListener("click", () => void act("change"));
element("tailscale").addEventListener("click", () => void act("tailscale"));
element("open-app").addEventListener("click", () => void act("open-app"));
window.addEventListener("online", () => void act("retry"));
