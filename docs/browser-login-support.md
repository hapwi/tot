# Work browser sign-in

## Current Rune desktop

Mac packages include Tot’s browser engine. On first use, sign in again and reinstall any extensions you need. The previous browser profile stays on this Mac. Tot keeps the new profile separate because the browser’s signing identity and Keychain item have changed.

Open the site in the Work area. On a loaded HTTPS page, choose **More browser controls → Sign in privately** before entering credentials. If Tot controls the tab, take control first. The same tab stays open and uses its existing local browser profile. Tot drops the tab from agent inventory, rejects new claims and stops returning pending observations. Site popups stay inside Tot and inherit the restriction. Close any sign-in popups, then choose **Done** or **Hand back to Tot** only once sensitive information is off the page. Other tabs on this desktop can reuse the site's session when the site permits it.

Private sign-in is not an incognito profile. It keeps automation and Tot's screenshot attachments away from the sign-in page. Enter an authenticator app, text message, or recovery code directly if the site offers one. When a verification popup closes, Tot returns you to the tab that opened it if that tab is still open. Private mode alone does not save credentials. Browser sessions on other devices stay separate.

If a passkey, security key, or another method cannot run in Tot, choose **Open in browser** on the private sign-in bar or **More browser controls → Open site in default browser** on the loaded HTTPS page. This starts at the site's home address so it does not pass along a one-time link or callback URL. Sign in from there. Your browser keeps its own session. This does not sign you in to Tot or copy cookies, passwords, or passkeys.

[Google may block embedded sign-in](https://support.google.com/accounts/answer/7675428?hl=en) even when you control the tab. On Google's rejection page, **Open site** opens the displayed HTTPS origin in your default browser. Check the address first. Tot uses the previous site in that tab or its opener and ignores Google's redirect parameters. If Tot has no eligible site, open the original website directly in your browser.

| Work browser | Autofill | Passkeys and hardware keys |
| --- | --- | --- |
| Mac package, Chromium (default) | Compatible extensions can show suggestions inside a page. Unlock the extension separately. | A new tab you control can show Chromium’s phone, tablet or USB security key options. macOS may ask for Bluetooth access when you choose a nearby device. |
| Linux, Chromium (default) | Compatible extensions can show suggestions inside a page. | Use another sign-in method or your default browser for passkeys. |
| macOS, WKWebView | No general Apple Passwords or third-party vault integration in this build. | A macOS 27.3 fixture exposed the WebAuthn API. Arbitrary-site passkeys and security keys still require Apple's browser authorization for the Rune bundle. No entitled build or authenticator was tested. |
| Linux, WebKitGTK | Save and fill one password per HTTPS origin in an embedded Work tab with an available desktop keyring. No import or vault integration. | A loopback fixture on WebKitGTK 2.54.3 returned no `PublicKeyCredential` or `navigator.credentials` in a secure context. Chromium exposed both APIs on the same fixture. No authenticator was connected or tested. |

The sign-in choices shown by a site are not capability detection. For example, a saved security-key label may refer to a password-manager credential or a physical key. Local fixtures verified standard one-time-code forms on macOS and Linux. They did not sign in to X or any other live service. Tot does not switch browsers automatically or transfer credentials.

[Apple's WKWebView passkey guidance](https://developer.apple.com/documentation/authenticationservices/supporting-passkeys) and [browser entitlement requirements](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential) describe different uses of AuthenticationServices. The [WebKitGTK WebAuthn issue](https://bugs.webkit.org/show_bug.cgi?id=205350) tracks support on Linux. [1Password's browser integration](https://support.1password.com/getting-started-browser/) relies on its extension. Tot does not provide a native bridge to the 1Password desktop app.

### Chrome Web Store extensions

In the Chromium Work area, open **Extensions** (the puzzle piece) beside the address bar. Choose **Manage extensions → Chrome Web Store**, open a listing and select **Add to Tot** beside the title. Review the requested site access. Expand **Permissions and compatibility** to see the full list and any limits. The store page cannot grant access on your behalf.

The extension manager is local to this desktop browser profile. New actions are pinned beside the address bar when space allows. Open an action there or from **Extensions**. Unpinning hides the shortcut and leaves the extension enabled. Save work in open tabs before installing, updating, disabling or removing extensions because the embedded browser may reload those pages. To update or remove an extension, expand its row in **Manage extensions**. **Check for update** opens a review of the latest store package. Tot verifies packages before activation and checks enabled files at startup.

Only compatible Manifest V3 extensions can run. Clicking a toolbar action can open a popup or the extension’s own setup tab. Setup stays private through redirects. You can close the tab to return at any time. A site that depends on a live `window.opener` connection to a popup may need a different sign-in method.

For 1Password, click its pinned icon and sign in through the extension. In the Mac package, Tot closes the private setup tab when 1Password requests its first-account completion page. Its in-page suggestions require an unlocked extension and a saved login matching the site. [1Password Universal Autofill](https://support.1password.com/mac-universal-autofill/) is a separate Mac desktop feature. Tot does not provide native messaging for desktop app unlock or access to the system passkey vault. An extension with site access may read the pages you visit, including private sign-in tabs.

Tabs that have been under agent control refuse passkey requests even after you take control. To use a passkey on Mac, open the site in a new tab yourself and choose **Sign in privately**. If you cancel the native prompt, you can choose another method on the page.

### Save and fill a password on Linux with WebKitGTK

In an embedded Work tab, open the HTTPS sign-in page and choose **Sign in privately**. Enter your username and password, then choose **More browser controls → Save password from this form** before you submit. Saving replaces the previous password for the same origin. The form needs one visible password field and a recognized username or email field, with a same-origin POST. Iframes, split sign-in flows, and new-password forms are not supported.

Next time, open that sign-in page privately and choose **Fill saved password**. Tot fills the fields without submitting. **Remove saved password** deletes the saved entry, but does not sign you out. An origin includes the scheme, hostname, and port. Subdomains and different ports do not share passwords.

Tot uses the local Secret Service through `secret-tool`. If either is unavailable, Tot reports the failure and does not write a backup file. Only the page receiving a fill gets the saved password. Tot does not send it to the host or the agent, and the site cannot request a fill from Tot. Native Wayland does not support the embedded view this feature needs. Tot does not open a second window or switch browsers to fill a password.

To rerun the Linux form fixture, build the Rune library tests with `cargo test --offline --locked --manifest-path apps/rune/Cargo.toml --lib --no-run`. Pass the test binary path printed by Cargo to `test/fixtures/rune-password-autofill.sh`. The fixture uses headless Sway, an ephemeral WebKit view, and a separate Secret Service session. It does not use the installed Tot profile.

### Passkeys and security keys in WebKit compatibility builds

- **macOS.** Keep WKWebView and let WebKit handle WebAuthn. Once Apple's managed browser entitlement is approved, sign a development build with a matching profile. Use Apple's browser access manager to request and check user authorization. In the existing Work tab, verify an isolated relying party against platform passkeys and a USB security key, including registration, sign-in, and cancellation. Test password-provider support separately. Tot's old Electron bridge is not necessary for WKWebView and does not establish Rune support. [Apple browser passkey guide](https://developer.apple.com/documentation/authenticationservices/passkey-use-in-web-browsers), [browser credential entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential), [native password credential scope](https://developer.apple.com/documentation/authenticationservices/credentialdatamanager/save%28password%3Afor%3Atitle%3A%29).
- **Linux.** Retest WebKitGTK when its [WebAuthn tracking issue](https://bugs.webkit.org/show_bug.cgi?id=205350) delivers support. For an earlier route on native Wayland, prototype a Qt WebEngine view rendered into the existing Rune panel. Qt exposes browser-process account selection, PIN, and cancellation through `webAuthUxRequested`. Test whether its offscreen Qt Quick renderer can host the WebEngine view with usable input and no separate window. [Qt WebAuth UX API](https://doc.qt.io/qt-6/qwebenginewebauthuxrequest.html), [Qt offscreen rendering](https://doc.qt.io/qt-6/qquickrendercontrol.html).
- **Linux prototype checks.** Keep a Tot-only profile. Test local registration and assertion with a virtual authenticator first, then a spare USB security key and any supported platform provider. Verify PIN and account prompts stay in the Work area and cancel on navigation or tab close. Native Wayland, virtual authenticators, physical keys, and vault integrations are separate acceptance checks.
- **Do not emulate WebAuthn in page JavaScript.** A USB transport library does not provide browser origin, relying party, frame, or user-presence checks. Tot needs a browser implementation that can enforce those rules. The legacy Electron desktop has a different app shell and profile. Opening it or a system browser does not satisfy the Work area requirement.

## Earlier Electron desktop

The remaining sections describe the Electron desktop only. Its Chromium profile, cookie importer, password store, protected Linux storage and gated Mac passkey bridge do not apply to Rune's WebKit profile. The read-only T3 Code reference at `232530d303` implements cookie import, protected Linux storage and gated Mac passkeys against Electron's session, WebContents and Chromium encryption APIs. Rune's native privacy boundary follows the same opt-in and local-session principles without porting those engine-specific APIs.

### Reuse browser logins on this device

Open **Tot Desktop → Settings → Browser**. Choose a discovered browser profile. For a single sign-in, enter the website and select **Import this site**. For a migration, leave the website blank and select **Import all cookies**. Confirm the one-time copy in Tot's native dialog. Quit the source browser completely before importing. Tot rechecks Chromium and Firefox locks before reading and before writing. Safari supplies an atomic cookie file without a browser lock.

If you use 1Password or a passkey, first sign in to the site in your regular browser. Quit that browser, choose its profile in Tot, enter the same site, and import. This copies only cookies the hostname can use, including applicable parent-domain cookies. Reload the site in Tot to check the login. Tot does not connect to your 1Password vault or acquire the passkey.

All native Tot tabs on this computer use **Tot on this device**, the existing `persist:tot-project-preview` partition. A remote Tot host and another desktop keep separate cookies. Import does not create a host browser profile or copy anything to another computer.

Before an in-app desktop update restarts Tot, it flushes the browser profile and temporarily encrypts eligible unpartitioned session cookies with the device keyring. The matching new version restores them once without changing their session lifetime. Sites can still revoke or expire a login server-side.

Matching cookies in Tot are replaced. Later login changes remain separate. Passwords, passkeys, extensions, browsing history and password vaults are not imported. Some sites require another sign-in. There is no extension or Web Store integration.

**Cancel import** stops further copying. Cookies already copied remain in Tot. The result reports copied, skipped and rejected counts. It also reports whether copies were saved to disk. Failed persistence is never reported as a successful import. Refresh profiles after resolving a running-browser or permission error.

### Private sign-in cards

When an agent reaches a supported sign-in form, Tot can show a private card in chat. Check the website address on the card, enter the requested details and select **Sign in privately**. Tot sends the values once to the exact open form, without adding them to chat history, saving them, or returning them to the agent. The agent checks the website after the form is submitted.

Private cards support same-origin HTTPS forms that submit a password or one-time code with a standard POST. Passkeys, embedded sign-in frames and custom sign-in flows use the browser's sign-in page directly.

### Source browser constraints

- macOS and Linux discover Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Helium, Firefox and Zen stores. macOS also discovers Arc and Safari. Linux includes native, Snap and Flatpak Firefox profiles and native/legacy/Flatpak Zen roots. Profiles must have an existing cookie store.
- Firefox and Zen use the same reader and import only the default container. Containers and partitioned cookies cannot be represented in Tot's shared partition and are skipped. Firefox's schema-specific expiry and SameSite handling are preserved. An existing Firefox lock requires a working `/usr/bin/python3` lock probe. An unavailable probe is reported explicitly.
- Chromium imports supported CBC cookies. macOS may ask for access to the browser's Safe Storage key through the system `security` utility. Denied access stops the import. Linux imports use `secret-tool` and the source browser's Secret Service application key. Missing tools, locked or missing keys and KWallet-only source keys produce an actionable limitation. Tot's own KWallet storage support is separate from source-key import.
- Chromium app-bound encryption, including `v20`, is not bypassed. Undecryptable cookies are counted and the result explains the encryption constraint. Legacy Linux source-cookie decryption does not enable plaintext storage in Tot.
- Safari requires **System Settings → Privacy & Security → Full Disk Access** for Tot. Use **Open Full Disk Access settings**, allow Tot, then refresh. macOS may require reopening Tot. Revoke this access after import if desired. Additional Safari stores use their directory identifiers when readable display-name metadata is unavailable.
- Safari SameSite metadata is undocumented. Its imported cookies use Lax. Expired cookies are skipped. Unknown cookie formats fail without guessing or widening scope.

The importer reads a private snapshot of SQLite stores and removes it after reading. Safari's atomic cookie file is read directly. Keys and cookie values stay in the desktop process and its local cookie store. The Settings bridge returns counts, fixed error reasons and browser/profile names. It never sends imported records, keys or raw OS errors to Tot's service, agents or logs. Existing authorized page automation still operates the logged-in browser.

### Protected Linux storage

Tot selects a protected password store before Electron readiness. Recognized GNOME and KDE sessions retain Chromium's backend selection. Other sessions select `gnome-libsecret`. `TOT_LINUX_PASSWORD_STORE` or `--password-store` may explicitly choose `gnome-libsecret`, `kwallet`, `kwallet5` or `kwallet6`. Plaintext and unknown overrides are rejected for persistent browsing. Avoid changing an existing installation's working backend.

After readiness, Tot requires an available encrypted backend. `basic_text`, unknown or locked/unavailable storage disables persistent browser tabs and cookie import, with an explanation in Settings. Unlock GNOME Keyring or KWallet and reopen Tot to retry. Tot does not silently create a plaintext replacement, clear a profile, migrate keys or reset existing encrypted sessions. The original profile partition and user-data location are retained. Existing encrypted cookies still require their original accessible keyring.

This implementation does not install, unlock, reconfigure or restart a system keyring. Synthetic tests cover selection and unavailable-storage behavior. Real GNOME and KWallet compatibility, upgrade continuity and locked-keyring prompts remain device checks.

### Source and verification

Adapted under MIT from T3 Code at `3d0049993`, primarily `apps/desktop/src/preview/BrowserImport` and `linuxSecretStorage.ts`. See [the retained T3 license](../apps/rune/assets/T3-LICENSE.txt). Cookie import does not copy passkeys. Native passkey support is described below.

Run the bounded synthetic behavior checks with `node --test test/browser-login-support.test.ts`. They create temporary browser metadata, SQLite stores and cookie records. They do not inspect personal browsers, keyrings, vaults or accounts. The live Settings surface and real OS prompts require separate device verification.

Electron's [safeStorage documentation](https://www.electronjs.org/docs/latest/api/safe-storage) describes protected backend detection and the `basic_text` limitation.

### Passkeys and password managers

Choose **Sign in privately** from the Browser menu. The current page stays open in the same tab and Tot disconnects automation from it. Use **Saved passwords** to fill a saved email or username, then use the menu again on the password step. To save a new account, choose **Save password from this form** before submitting it. Tot matches the exact HTTPS origin and lets you remove saved passwords from the same menu. Passwords stay encrypted on this desktop. Tot's browser automation cannot attach to the private sign-in tab. The browser shares its resulting login session with your other Tot tabs.

This fills passwords saved in Tot. Apple Passwords and third-party password vaults continue to own the credentials they manage.

In a **signed Mac build provisioned for browser passkeys**, open the website in Tot's Browser and choose its explicit **Sign in with a passkey** or **Create a passkey** action. The native macOS sheet handles account selection, unlocking and approval. Enable your provider in **System Settings → AutoFill & Passwords**. Apple Passwords and compatible providers such as 1Password remain the credential owners; Tot does not read their vaults or export private keys. 1Password's [native macOS credential-provider support](https://1password.com/blog/1password-product-enhancements-smarter-autofill-phishing-prevention) supplies passkeys to compatible desktop apps.

**Settings → Browser → Passkeys & password managers** reports this device's configuration. A Mac connected to a Linux host authenticates locally on the Mac. A phone using a desktop's browser still needs the person at that desktop to approve its native prompt. Background tabs cannot trigger Tot's native bridge. Opening another page or closing a tab discards a pending result, including same-origin navigation.

The bridge supports explicit top-level registration and sign-in. Conditional autofill suggestions and cross-origin iframe passkeys are not supported; open the sign-in page itself. Cancelling the macOS sheet rejects the website request. If the website aborts first, its promise rejects immediately, but the native sheet may still need to be cancelled before another request can run. Only one native sheet runs at a time. Unsupported registration algorithms are rejected; the current native adapter negotiates ES256.

A **Touch ID only** build uses credentials created in Tot's local partition; it does not unlock existing Apple Passwords or 1Password vault passkeys. An **unconfigured Mac build** or **Linux build** cannot offer those vaults inside Tot. Chromium security-key behavior is retained where available, without a claim of hardware acceptance. Use **Open externally** in the Browser toolbar to sign in with your normal browser/password manager. If needed, quit that browser and import its cookies into Tot. The website decides whether that copied session is reusable; this is not a passkey transfer or a guaranteed login handoff. Tot does not install browser extensions.

### Mac signing configuration

Apple's [browser-passkey entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential) is a managed capability. A provisioning profile for **com.hapwi.tot**, issued to the signing team and authorizing `com.apple.developer.web-browser.public-key-credential`, is required for arbitrary websites. Merely adding an entitlement to a plist or enabling Electron Touch ID does not grant access to existing synced passkeys.

For an authorized Mac build, set `TOT_MAC_PROVISIONING_PROFILE` to the profile file alongside the existing `TOT_MAC_SIGN_IDENTITY`. Release CI accepts the profile as the base64-encoded repository secret `TOT_MAC_PROVISIONING_PROFILE_BASE64`. The build decodes the signed profile, validates its expiry, team and exact application identifier, adds only authorized browser/keychain entitlements to the main app, embeds the profile through the signer, and records the capabilities in package and artifact metadata. Browser-passkey builds declare HTTP and HTTPS in the app bundle and open links delivered by macOS in a normal Tot browser tab. The native module must load in Electron before packaging can advertise browser passkeys. Helpers keep their existing entitlements. Builds without a profile keep working with the documented fallback. An invalid supplied profile fails packaging.

No profile has been created, uploaded or approved by this source change. Provisioning, signed Mac packaging and live Apple Passwords/1Password registration, sign-in and cancellation must be verified before describing this feature as working on a particular Mac installation. Merge does not install or activate a new client.

### Implementation and bounded checks

Adapted under the retained MIT license from T3 Code `9830b857dea6aa402af0bcbaa77601e2284300d5`: `Passkeys`, `PasskeyBridge`, `PasskeyBackendMac`, `PasskeyAttestation` and the profile-gated signing design. Tot retains `contextIsolation: true`, sandboxing, its existing device-local partition and its native `WebContentsView` ownership. The bridge is installed in the page world through Electron's context bridge; only its two credential operations cross to per-tab IPC. Origin comes from the committed main frame, never from page-supplied data. The existing Electron version stays pinned; the native passkey module and public-suffix validator are desktop-only dependencies.

Install the locked desktop dependencies with `vp install --frozen-lockfile --ignore-scripts -- --omit=peer` in `desktop/` before these checks. `node --test test/browser-passkeys.test.ts` checks request ownership, navigation, native failures, account selection, credential conversion, RP/allow-list handling and signing gates with synthetic data. `node test/fixtures/browser-passkey-electron.ts` checks the actual staged sandboxed preload in an isolated Electron profile using a local synthetic page; Linux needs an X display. Neither test accesses real accounts or validates a Mac authentication sheet.
