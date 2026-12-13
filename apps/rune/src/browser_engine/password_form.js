/* oxlint-disable-next-line no-unused-expressions -- Passed as a function to Chromium. */
({ origin, href, operation, ticket, credential }) => {
  if (window.top !== window || !window.isSecureContext ||
      location.origin !== origin || location.href !== href) return null;

  const usable = input => input instanceof HTMLInputElement &&
    !input.matches(":disabled") && !input.readOnly && input.checkVisibility({
      checkOpacity: true, checkVisibilityCSS: true,
    }) && input.getClientRects().length > 0;
  const autocomplete = input => input.autocomplete.toLowerCase().split(/\s+/);
  const passwords = [...document.querySelectorAll('input[type="password"]')].filter(usable);
  if (passwords.length !== 1) return null;
  const [password] = passwords;
  const form = password.form;
  const local = url => {
    try {
      const target = new URL(url, document.baseURI);
      return target.origin === origin && !target.username && !target.password;
    } catch { return false; }
  };
  if (!form || form.method !== "post" || !local(form.action) ||
      (form.target && form.target.toLowerCase() !== "_self") ||
      autocomplete(password).includes("new-password")) return null;

  for (const field of document.querySelectorAll(
    'button[formaction], input[formaction], button[formmethod], input[formmethod], button[formtarget], input[formtarget]',
  )) {
    if (field.form !== form) continue;
    if ((field.hasAttribute("formaction") && !local(field.formAction)) ||
        (field.hasAttribute("formmethod") && field.formMethod !== "post") ||
        (field.hasAttribute("formtarget") && field.formTarget.toLowerCase() !== "_self")) return null;
  }
  const names = [...form.elements].filter(field => usable(field) &&
    ["text", "email", "tel"].includes(field.type) &&
    (autocomplete(field).some(token => token === "username" || token === "email") ||
     field.type === "email" || field.name.toLowerCase() === "username"));
  if (names.length !== 1) return null;
  const [username] = names;

  if (operation === "read") {
    return username.value && password.value && username.value.length <= 320 &&
      password.value.length <= 4096
      ? JSON.stringify({ username: username.value, password: password.value }) : null;
  }
  if (operation === "arm") {
    if (password.value) return null;
    globalThis.totPasswordTarget = { ticket, username, password };
    return "ready";
  }

  const target = globalThis.totPasswordTarget;
  delete globalThis.totPasswordTarget;
  if (!target || target.ticket !== ticket || target.username !== username ||
      target.password !== password || password.value ||
      (username.value && username.value !== credential.username)) return null;

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setValue.call(username, credential.username);
  setValue.call(password, credential.password);
  for (const input of [username, password]) {
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return "filled";
}
