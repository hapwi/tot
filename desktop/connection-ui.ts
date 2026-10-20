const input = document.querySelector('#origin');
const error = document.querySelector('#error');
const button = document.querySelector('button');
window.totConnection.read().then((settings) => {
  input.value = settings.origin;
  if (!settings.remoteOnly) document.querySelector('#hint').textContent = 'Select your configured Tot HTTPS host, or use an existing local Tot service at its exact loopback HTTP address.';
  if (settings.environmentOverride) { error.textContent = 'This launch uses TOT_DESKTOP_SERVICE. Remove that environment override to change the saved address.'; button.disabled = true; }
  input.focus();
}).catch(() => { error.textContent = 'Connection settings are unavailable. Close and reopen Tot.'; });
document.querySelector('#connection').addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  try {
    const result = await window.totConnection.save(input.value.trim());
    if (result?.error) error.textContent = result.error;
  } catch { error.textContent = 'Could not save the connection. Try again.'; }
  finally { button.disabled = false; }
});
