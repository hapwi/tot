#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  load)
    for name in CERTIFICATE_P12 CERTIFICATE_PASSWORD NOTARY_KEY NOTARY_KEY_ID NOTARY_ISSUER; do
      if [[ -z "${!name:-}" ]]; then echo "Missing Mac signing secret for $name." >&2; exit 1; fi
    done
    umask 077
    keychain="$RUNNER_TEMP/tot-signing.keychain-db"
    password="$(openssl rand -hex 24)"
    security create-keychain -p "$password" "$keychain"
    security set-keychain-settings -lut 21600 "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    printf '%s' "$CERTIFICATE_P12" | base64 --decode > "$RUNNER_TEMP/tot-signing.p12"
    security import "$RUNNER_TEMP/tot-signing.p12" -k "$keychain" -P "$CERTIFICATE_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
    rm -f "$RUNNER_TEMP/tot-signing.p12"
    curl -fsSL -o "$RUNNER_TEMP/DeveloperIDG2CA.cer" https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer
    security import "$RUNNER_TEMP/DeveloperIDG2CA.cer" -k "$keychain"
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" > /dev/null
    existing=()
    while IFS= read -r line; do existing+=("$(echo "$line" | tr -d ' "')"); done < <(security list-keychains -d user)
    security list-keychains -d user -s "$keychain" "${existing[@]}"
    identity="$(security find-identity -v -p codesigning "$keychain" | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p' | head -1)"
    if [[ -z "$identity" ]]; then echo "The signing certificate is not a Developer ID Application identity." >&2; exit 1; fi
    printf '%s\n' "$NOTARY_KEY" > "$RUNNER_TEMP/tot-notary.p8"
    if [[ -n "${PASSKEY_PROFILE:-}" ]]; then
      printf '%s' "$PASSKEY_PROFILE" | base64 --decode > "$RUNNER_TEMP/tot-passkeys.provisionprofile"
      echo "TOT_MAC_PROVISIONING_PROFILE=$RUNNER_TEMP/tot-passkeys.provisionprofile" >> "$GITHUB_ENV"
    fi
    {
      echo "TOT_MAC_SIGN_IDENTITY=$identity"
      echo "TOT_NOTARY_KEY=$RUNNER_TEMP/tot-notary.p8"
      echo "TOT_NOTARY_KEY_ID=$NOTARY_KEY_ID"
      echo "TOT_NOTARY_ISSUER=$NOTARY_ISSUER"
    } >> "$GITHUB_ENV"
    ;;
  cleanup)
    security delete-keychain "$RUNNER_TEMP/tot-signing.keychain-db" 2>/dev/null || true
    rm -f "$RUNNER_TEMP/tot-notary.p8" "$RUNNER_TEMP/tot-signing.p12" "$RUNNER_TEMP/tot-passkeys.provisionprofile" "$RUNNER_TEMP/DeveloperIDG2CA.cer"
    printf '%s=\n' TOT_MAC_SIGN_IDENTITY TOT_NOTARY_KEY TOT_NOTARY_KEY_ID TOT_NOTARY_ISSUER TOT_MAC_PROVISIONING_PROFILE >> "$GITHUB_ENV"
    ;;
  *)
    echo "Usage: ci-mac-signing.sh load|cleanup" >&2
    exit 2
    ;;
esac
