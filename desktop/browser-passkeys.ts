// Account selection adapted from T3 Code (MIT), 9830b857d. See T3-LICENSE.txt.
import type { Session, WebContents, BrowserWindow, Dialog, App } from "electron";
import type { PasskeyBackend } from "./browser-passkey-backend.ts";
import type { PasskeyCeremonyResult } from "./browser-passkey-bridge.ts";

export type PasskeyConfiguration = {
  browserPasskeys?: boolean;
  touchIdKeychainAccessGroup?: string;
};
export type PasskeyStatus = {
  status: "system" | "touch-id" | "unavailable";
  message: string;
};

export function passkeyStatus(
  platform: string,
  configuration: PasskeyConfiguration,
): PasskeyStatus {
  if (platform === "darwin" && configuration.browserPasskeys)
    return {
      status: "system",
      message:
        "Use the site's passkey button to open the macOS prompt. Enable Apple Passwords or 1Password in System Settings → AutoFill & Passwords, then unlock your provider. Approve on this Mac; a remote Tot host cannot approve for you. Autofill suggestions and cross-origin embedded sign-ins are not supported; open the sign-in page directly.",
    };
  if (platform === "darwin" && configuration.touchIdKeychainAccessGroup)
    return {
      status: "touch-id",
      message:
        "Touch ID can use passkeys created in Tot on this Mac. Apple Passwords and 1Password passkeys require a Tot build authorized by Apple for browser passkeys. For existing vault passkeys, open the site externally, sign in, then import cookies here if the site supports it.",
    };
  return {
    status: "unavailable",
    message:
      platform === "darwin"
        ? "This build is not configured for Apple Passwords or 1Password passkeys. Open the site externally and sign in with your password manager, then import cookies here if the site supports it. Cookie import does not copy passkeys."
        : "Apple Passwords and 1Password vaults are not connected to Tot's embedded browser on this platform. Open the site externally and sign in with your password manager, then import cookies here if the site supports it. Hardware security keys use Chromium where supported; Tot does not install browser extensions.",
  };
}

export async function configurePasskeys(
  app: Pick<App, "isPackaged" | "configureWebAuthn">,
  platform: string,
  metadata: PasskeyConfiguration,
) {
  const configuration: PasskeyConfiguration =
    platform === "darwin" && app.isPackaged ? { ...metadata } : {};
  if (configuration.touchIdKeychainAccessGroup) {
    try {
      app.configureWebAuthn({
        touchID: { keychainAccessGroup: configuration.touchIdKeychainAccessGroup },
      });
    } catch {
      delete configuration.touchIdKeychainAccessGroup;
    }
  }
  // Check the packaged native module before advertising support. Never prompt or enumerate vaults.
  if (configuration.browserPasskeys) {
    try {
      const nativeModule = "@electron-webauthn/macos";
      await import(nativeModule);
    } catch {
      delete configuration.browserPasskeys;
    }
  }
  return configuration;
}

const notAllowed: PasskeyCeremonyResult = { success: false, error: "NotAllowedError" };
const trustworthy = (origin: string) => {
  try {
    const url = new URL(origin);
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    );
  } catch {
    return false;
  }
};

/** One native prompt per desktop, and only the focused Tot browser's top-level document. */
export class BrowserPasskeys {
  #pending = false;
  readonly backend: PasskeyBackend;
  constructor(backend: PasskeyBackend) {
    this.backend = backend;
  }

  attach(guest: WebContents, owner: () => BrowserWindow | null) {
    let generation = 0;
    const navigate = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
      if (mainFrame && !inPlace) generation++;
    };
    guest.on("did-start-navigation", navigate);
    const serve = async (
      event: Electron.IpcMainInvokeEvent,
      publicKey: unknown,
      kind: "create" | "get",
    ): Promise<PasskeyCeremonyResult> => {
      const frame = event.senderFrame;
      const host = owner();
      if (
        event.sender !== guest ||
        guest.isDestroyed() ||
        !frame ||
        frame !== guest.mainFrame ||
        !host ||
        host.isDestroyed() ||
        !host.isVisible() ||
        !host.isFocused() ||
        !guest.isFocused() ||
        this.#pending
      )
        return notAllowed;
      const origin = frame.origin;
      if (!trustworthy(origin)) return notAllowed;
      if (!publicKey || typeof publicKey !== "object")
        return { success: false, error: "TypeError" };
      const document = generation;
      const timeout = (publicKey as { timeout?: unknown }).timeout;
      const milliseconds =
        (typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
          ? Math.min(timeout, 3_600_000)
          : 600_000) + 5_000;
      this.#pending = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const ceremony =
          kind === "create"
            ? this.backend.create(publicKey as PublicKeyCredentialCreationOptions, {
                origin,
                nativeWindowHandle: host.getNativeWindowHandle(),
              })
            : this.backend.get(publicKey as PublicKeyCredentialRequestOptions, {
                origin,
                nativeWindowHandle: host.getNativeWindowHandle(),
              });
        // Keep the prompt slot occupied until the native operation actually settles, even after timeout.
        void ceremony.then(
          () => {
            this.#pending = false;
          },
          () => {
            this.#pending = false;
          },
        );
        const result = await Promise.race([
          ceremony,
          new Promise<PasskeyCeremonyResult>((resolve) => {
            timer = setTimeout(() => resolve(notAllowed), milliseconds);
          }),
        ]);
        return !guest.isDestroyed() &&
          !frame.isDestroyed() &&
          frame === guest.mainFrame &&
          frame.origin === origin &&
          generation === document
          ? result
          : notAllowed;
      } catch {
        this.#pending = false;
        return notAllowed;
      } finally {
        clearTimeout(timer);
      }
    };
    guest.ipc.handle("tot:passkey-create", (event, input) => serve(event, input, "create"));
    guest.ipc.handle("tot:passkey-get", (event, input) => serve(event, input, "get"));
    // Electron destroys per-WebContents IPC handlers with the tab.
  }
}

const installed = new WeakSet<Session>();
export function installPasskeyAccountSelection(
  session: Session,
  dialog: Pick<Dialog, "showMessageBox">,
  owner: (frame: Electron.WebFrameMain | null) => BrowserWindow | null,
) {
  if (installed.has(session)) return;
  installed.add(session);
  session.on("select-webauthn-account", (_event, details, callback) => {
    void (async () => {
      const parent = owner(details.frame);
      if (!parent || parent.isDestroyed() || !parent.isFocused() || !details.accounts.length)
        return undefined;
      if (details.accounts.length === 1) return details.accounts[0]!.credentialId;
      const { response } = await dialog.showMessageBox(parent, {
        type: "none",
        message: "Choose a passkey",
        detail: details.relyingPartyId,
        buttons: [
          ...details.accounts.map((a) =>
            a.name && a.displayName && a.name !== a.displayName
              ? `${a.displayName} (${a.name})`
              : a.name || a.displayName || "Unnamed passkey",
          ),
          "Cancel",
        ],
        cancelId: details.accounts.length,
        defaultId: 0,
        noLink: true,
      });
      return details.accounts[response]?.credentialId;
    })().then(
      (id) => callback(id),
      () => callback(),
    );
  });
}
