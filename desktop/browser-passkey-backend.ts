// Adapted from T3 Code (MIT), 9830b857dea6aa402af0bcbaa77601e2284300d5.
// Copyright T3 Tools Inc. See T3-LICENSE.txt.
import type { PasskeyCeremonyResult } from "./browser-passkey-bridge.ts";

export interface PasskeyCeremonyContext {
  /** The committed origin of the frame that asked; never the page's own claim. */
  readonly origin: string;
  readonly nativeWindowHandle: Buffer;
}

export interface PasskeyBackend {
  readonly create: (
    publicKey: PublicKeyCredentialCreationOptions,
    context: PasskeyCeremonyContext,
  ) => Promise<PasskeyCeremonyResult>;
  readonly get: (
    publicKey: PublicKeyCredentialRequestOptions,
    context: PasskeyCeremonyContext,
  ) => Promise<PasskeyCeremonyResult>;
}
