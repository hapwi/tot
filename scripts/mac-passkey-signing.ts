import type { PasskeyConfiguration } from "../desktop/browser-passkeys.ts";

export const BROWSER_PASSKEY_ENTITLEMENT = "com.apple.developer.web-browser.public-key-credential";

/** Accept only a decoded, unexpired profile for this exact signed application. */
export function macPasskeyConfiguration(
  profile: {
    ExpirationDate?: string;
    TeamIdentifier?: string[];
    Entitlements?: Record<string, unknown>;
  },
  team: string,
  bundle: string,
  now = Date.now(),
): PasskeyConfiguration {
  const entitlements = profile.Entitlements;
  if (
    !profile.TeamIdentifier?.includes(team) ||
    !Number.isFinite(Date.parse(profile.ExpirationDate ?? "")) ||
    Date.parse(profile.ExpirationDate!) <= now ||
    entitlements?.["com.apple.application-identifier"] !== `${team}.${bundle}` ||
    entitlements?.["com.apple.developer.team-identifier"] !== team
  )
    throw new Error(
      "The Mac passkey provisioning profile must be unexpired and match Tot's signing team and bundle ID.",
    );
  const group = `${team}.${bundle}.webauthn`;
  const groups = entitlements["keychain-access-groups"];
  const touchIdKeychainAccessGroup =
    Array.isArray(groups) &&
    groups.some((g) => typeof g === "string" && (g === group || g === `${team}.*`))
      ? group
      : undefined;
  const browserPasskeys = entitlements[BROWSER_PASSKEY_ENTITLEMENT] === true;
  if (!browserPasskeys && !touchIdKeychainAccessGroup)
    throw new Error(
      "The provisioning profile authorizes neither browser passkeys nor Tot's Touch ID keychain group.",
    );
  return { browserPasskeys, ...(touchIdKeychainAccessGroup ? { touchIdKeychainAccessGroup } : {}) };
}

const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
export function macPasskeyEntitlements(
  base: string,
  configuration: PasskeyConfiguration,
  team: string,
  bundle: string,
) {
  const additions = `
  <key>com.apple.application-identifier</key><string>${xml(`${team}.${bundle}`)}</string>
  <key>com.apple.developer.team-identifier</key><string>${xml(team)}</string>
  ${configuration.browserPasskeys ? `<key>${BROWSER_PASSKEY_ENTITLEMENT}</key><true/>` : ""}
  ${configuration.touchIdKeychainAccessGroup ? `<key>keychain-access-groups</key><array><string>${xml(configuration.touchIdKeychainAccessGroup)}</string></array>` : ""}
`;
  return base.replace("</dict>", additions + "</dict>");
}
