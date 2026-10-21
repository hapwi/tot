const input = document.querySelector<HTMLInputElement>("#origin")!;
const error = document.querySelector<HTMLElement>("#error")!;
const button = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const hostButton = document.querySelector<HTMLButtonElement>("#host")!;
const invitationButton = document.querySelector<HTMLButtonElement>("#invitation")!;
async function chooseRole(value: string) {
  for (const control of [button, hostButton, invitationButton]) control.disabled = true;
  error.textContent =
    value === "host" ? "Preparing your host and preserving any existing state…" : "";
  try {
    const result = await window.totConnection.save(value);
    error.textContent = result.error ?? "";
  } catch (cause) {
    error.textContent =
      cause instanceof Error
        ? cause.message
        : "Tot setup failed. Your existing state is preserved.";
  } finally {
    for (const control of [button, hostButton, invitationButton]) control.disabled = false;
  }
}
hostButton.addEventListener("click", () => {
  void chooseRole("host");
});
invitationButton.addEventListener("click", () => {
  void chooseRole("invitation");
});
window.totConnection
  .read()
  .then((settings) => {
    input.value = settings.origin;
    hostButton.hidden = !settings.canHost;
    document.querySelector<HTMLElement>("#host-hint")!.hidden = !settings.canHost;
    if (!settings.remoteOnly)
      document.querySelector<HTMLElement>("#hint")!.textContent =
        "Select your configured Tot HTTPS host, or use an existing local Tot service at its exact loopback HTTP address.";
    if (settings.environmentOverride) {
      error.textContent =
        "This launch uses TOT_DESKTOP_SERVICE. Remove that environment override to change the saved address.";
      button.disabled = true;
      hostButton.disabled = true;
      invitationButton.disabled = true;
    }
    input.focus();
  })
  .catch(() => {
    error.textContent = "Connection settings are unavailable. Close and reopen Tot.";
  });
document
  .querySelector<HTMLFormElement>("#connection")!
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      const result = await window.totConnection.save(input.value.trim());
      if (result?.error) error.textContent = result.error;
    } catch {
      error.textContent = "Could not save the connection. Try again.";
    } finally {
      button.disabled = false;
    }
  });
