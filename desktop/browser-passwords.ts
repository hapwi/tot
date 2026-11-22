import type { BrowserWindow, MenuItemConstructorOptions, SafeStorage, WebContents } from "electron";
import { Menu, dialog } from "electron";
import { readBrowserProfile, writeBrowserProfile } from "./browser-profile.ts";

type Credential = { origin: string; username: string; password: string };

export function browserPasswordOrigin(url: string) {
  try {
    const page = new URL(url);
    return page.protocol === "https:" && !page.username && !page.password ? page.origin : null;
  } catch {
    return null;
  }
}

// Runs in an isolated world in the private tab's top-level page.
function passwordForm(
  origin: string,
  operation: "read" | "fill" | "check",
  credential?: Partial<Credential>,
) {
  if (window.top !== window || location.origin !== origin) return null;
  const usable = (input: HTMLInputElement) =>
    !input.disabled &&
    !input.readOnly &&
    input.getClientRects().length > 0 &&
    getComputedStyle(input).visibility === "visible";
  const passwords = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type="password"]'),
  ).filter((input) => usable(input) && !input.autocomplete.split(" ").includes("new-password"));
  const focused = document.activeElement;
  const password =
    passwords.find((input) => input === focused) ?? (passwords.length === 1 ? passwords[0] : null);
  const nearby = password?.form
    ? Array.from(password.form.elements)
    : Array.from(document.querySelectorAll("input"));
  const names = nearby.filter(
    (input): input is HTMLInputElement =>
      input instanceof HTMLInputElement && usable(input) && /^(text|email|tel)$/.test(input.type),
  );
  const named = names.filter(
    (input) =>
      input.type === "email" ||
      input.name === "identifier" ||
      input.autocomplete.split(/\s+/).some((token) => token === "username" || token === "email"),
  );
  const username =
    named.find((input) => input === focused) ??
    (named.length === 1 ? named[0] : password && names.length === 1 ? names[0] : null);
  const safe = (input: HTMLInputElement | null | undefined) =>
    !input?.form || new URL(input.form.action).origin === origin;
  if (!safe(password) || !safe(username)) return null;
  const heldUsername = nearby.find(
    (input) =>
      input instanceof HTMLInputElement &&
      input.type === "hidden" &&
      input.autocomplete.split(/\s+/).includes("username"),
  ) as HTMLInputElement | undefined;
  const account = username?.value || heldUsername?.value || "";
  if (operation === "check")
    return { username: Boolean(username), password: Boolean(password), account };
  if (operation === "read")
    return password ? { username: account, password: password.value } : null;
  if (!credential) return null;
  function fill(input: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (username && credential.username) fill(username, credential.username);
  if (password && credential.password) {
    if (!username && account && credential.username && account !== credential.username)
      return false;
    fill(password, credential.password);
    password.focus();
    return true;
  }
  if (username && credential.username) username.focus();
  return Boolean(username && credential.username);
}

export class BrowserPasswords {
  readonly #file: string;
  readonly #storage: Pick<SafeStorage, "encryptString" | "decryptString">;
  readonly #accounts = new WeakMap<
    WebContents,
    { origin: string; username: string; expiresAt: number }
  >();
  constructor(file: string, storage: Pick<SafeStorage, "encryptString" | "decryptString">) {
    this.#file = file;
    this.#storage = storage;
  }

  rememberUsername(contents: WebContents, value: unknown) {
    const origin = browserPasswordOrigin(contents.getURL());
    if (origin && typeof value === "string" && value.trim() && value.length <= 320)
      this.#accounts.set(contents, {
        origin,
        username: value.trim(),
        expiresAt: Date.now() + 15 * 60_000,
      });
  }

  async open(contents: WebContents, window: BrowserWindow, available: () => boolean) {
    const origin = browserPasswordOrigin(contents.getURL());
    if (!origin || !available()) return;
    const frame = contents.mainFrame;
    let valid = true;
    const navigated = (event: { isMainFrame: boolean }) => {
      if (event.isMainFrame) valid = false;
    };
    contents.on("did-start-navigation", navigated);
    const current = () =>
      valid &&
      !contents.isDestroyed() &&
      contents.mainFrame === frame &&
      browserPasswordOrigin(contents.getURL()) === origin &&
      available();
    const form = async (operation: "read" | "fill" | "check", credential?: Partial<Credential>) => {
      if (!current()) return null;
      return contents.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: `(${passwordForm.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(operation)}, ${JSON.stringify(credential)})`,
        },
      ]);
    };
    const read = () => readBrowserProfile<Credential[]>(this.#file, this.#storage) ?? [];
    const run = (action: () => Promise<void>) => () => {
      void action()
        .catch(() => {
          if (!window.isDestroyed())
            dialog.showErrorBox(
              "Could not use saved passwords",
              "Check that this device’s keyring is unlocked and try again.",
            );
        })
        .finally(() => contents.off("did-start-navigation", navigated));
    };
    try {
      const fields = await form("check");
      if (!current()) {
        contents.off("did-start-navigation", navigated);
        return;
      }
      const saved = read().filter((item) => item.origin === origin);
      let acted = false;
      const items: MenuItemConstructorOptions[] = [
        { label: new URL(origin).host, enabled: false },
        { type: "separator" },
        ...(!saved.length
          ? [{ label: "No passwords saved in Tot for this site", enabled: false }]
          : []),
        ...saved.map((item) => ({
          label: item.username ? `Fill ${item.username}` : "Fill saved password",
          enabled: Boolean(
            fields?.password
              ? fields.username || !fields.account || fields.account === item.username
              : fields?.username && item.username,
          ),
          click: () => {
            acted = true;
            run(async () => {
              if (await form("fill", fields?.password ? item : { username: item.username })) {
                this.rememberUsername(contents, item.username);
                if (current()) contents.focus();
              }
            })();
          },
        })),
        {
          label:
            fields?.username && !fields.password
              ? "Save your password on the next step"
              : "Save password from this form…",
          enabled: Boolean(fields?.password),
          click: () => {
            acted = true;
            run(async () => {
              const values = await form("read");
              if (!values?.password || !current()) return;
              const previous = this.#accounts.get(contents);
              const remembered =
                previous?.origin === origin && previous.expiresAt > Date.now()
                  ? previous.username
                  : "";
              const username = values.username || remembered;
              const { password } = values;
              if (
                typeof username !== "string" ||
                username.length > 320 ||
                typeof password !== "string" ||
                password.length > 4096
              )
                return;
              const result = await dialog.showMessageBox(window, {
                type: "question",
                title: "Save password",
                message: `Save this password for ${new URL(origin).host}?`,
                detail: username
                  ? `Account: ${username}`
                  : "This password stays in this device’s Tot browser.",
                buttons: ["Cancel", "Save password"],
                defaultId: 0,
                cancelId: 0,
              });
              if (result.response !== 1 || !current()) return;
              const rows = read().filter(
                (row) => row.origin !== origin || row.username !== username,
              );
              writeBrowserProfile(this.#file, this.#storage, [
                ...rows,
                { origin, username, password },
              ]);
            })();
          },
        },
      ];
      if (saved.length)
        items.push({
          label: "Remove saved password",
          submenu: saved.map((item) => ({
            label: item.username || "Saved password",
            click: () => {
              acted = true;
              run(async () => {
                if (!current()) return;
                const answer = await dialog.showMessageBox(window, {
                  message: `Remove the saved password for ${new URL(origin).host}?`,
                  buttons: ["Cancel", "Remove password"],
                  cancelId: 0,
                  defaultId: 0,
                });
                if (answer.response === 1 && current())
                  writeBrowserProfile(
                    this.#file,
                    this.#storage,
                    read().filter((row) => row.origin !== origin || row.username !== item.username),
                  );
              })();
            },
          })),
        });
      Menu.buildFromTemplate(items).popup({
        window,
        callback: () => {
          if (!acted) contents.off("did-start-navigation", navigated);
        },
      });
    } catch (error) {
      contents.off("did-start-navigation", navigated);
      throw error;
    }
  }
}
