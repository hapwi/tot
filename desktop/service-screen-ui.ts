import type { ServiceScreenState } from "./types.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const bridge = window.totServiceScreen;
const render = (state: ServiceScreenState) => {
  const address = new URL(state.origin);
  const tailscale = address.hostname.endsWith(".ts.net");
  element("host").textContent = address.host;
  element("hint").textContent =
    address.protocol === "http:"
      ? "Waiting for Tot on this computer. We’ll connect automatically when it’s ready."
      : tailscale
        ? "Check that Tailscale is connected and your Tot host is online. We’ll reconnect automatically."
        : "Check your connection and make sure your Tot host is online. We’ll reconnect automatically.";
  element("title").textContent = state.updating ? "Updating Tot" : "Connecting to Tot";
  element("status").textContent =
    state.detail || (state.checking ? "Checking connection…" : "Waiting for your host");
  element<HTMLButtonElement>("retry").disabled = state.checking;
  element<HTMLButtonElement>("change").disabled = Boolean(state.updating);
  element("tailscale").hidden = !state.canOpenTailscale;
  element("retry").classList.toggle("primary", !state.canOpenTailscale);
  element("details").hidden = !state.error;
  element("error").textContent = state.error;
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
