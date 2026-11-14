import type { ServiceScreenState } from "./types.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const bridge = window.totServiceScreen;

// Installer stage records (src/shared/host-update.ts) are written for diagnostics; show short labels.
const updateStages: Record<string, { label: string; step?: number }> = {
  "Verifying and staging the bundled Tot backend before stopping the host.": {
    label: "Preparing the update",
    step: 1,
  },
  "Saving conversation state and checking active work before updating the host.": {
    label: "Saving your work",
    step: 2,
  },
  "Installing and waiting for the matching Tot backend to become ready.": {
    label: "Installing the update",
    step: 3,
  },
  "Starting the Tot host and verifying its version and conversation identity.": {
    label: "Starting Tot",
    step: 4,
  },
  "Tot host verified. Reconnecting the interface…": { label: "Almost ready" },
  "The update did not finish. Restoring the previous host.": {
    label: "Restoring the previous version",
  },
  "Installing the update. Tot will reconnect automatically.": { label: "Installing the update" },
};
const updateSteps = 4;

const showProgress = (label: string, step?: number, percent?: number) => {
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
  element("stage-label").textContent = label;
  element("step").textContent = step ? `· Step ${step} of ${updateSteps}` : "";
  element("step").hidden = !step;
};

const render = (state: ServiceScreenState) => {
  const address = new URL(state.origin);
  const local = address.protocol === "http:";
  const tailscale = address.hostname.endsWith(".ts.net");
  const failed = !state.updating && Boolean(state.error || !state.checking);
  let title: string;
  let hint: string;
  if (state.updating) {
    const stage = state.detail ? updateStages[state.detail] : undefined;
    const restoring = stage?.label === "Restoring the previous version";
    title = "Updating Tot";
    hint = restoring
      ? "The update didn’t finish, so Tot is going back to the version you had."
      : "Tot will be back in a moment.";
    showProgress(stage?.label ?? "Getting ready", stage?.step, state.progress);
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
  element("status").textContent = state.checking
    ? "Checking again…"
    : "Couldn’t connect. Trying again shortly.";
  const retry = element<HTMLButtonElement>("retry");
  retry.disabled = !failed || state.checking;
  retry.textContent = state.checking ? "Checking…" : "Try again";
  retry.classList.toggle("primary", !state.canOpenTailscale);
  element<HTMLButtonElement>("change").disabled = !failed;
  element("tailscale").hidden = !failed || !state.canOpenTailscale;
  element("details").hidden = !failed;
  element("error").textContent = failed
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
const act = async (action: "retry" | "change" | "tailscale") => {
  try {
    await bridge.action(action);
  } catch {
    element("status").textContent = "That action couldn’t open. Please try again.";
  }
};
element("retry").addEventListener("click", () => void act("retry"));
element("change").addEventListener("click", () => void act("change"));
element("tailscale").addEventListener("click", () => void act("tailscale"));
window.addEventListener("online", () => void act("retry"));
