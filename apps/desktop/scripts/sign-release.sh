#!/bin/bash
# Run on a fresh macOS GitHub runner after the unsigned app passes its tests.
set +x
set -euo pipefail
umask 077
: "${APPLE_CERTIFICATE:?Missing base64 Developer ID Application P12}"
: "${APPLE_CERTIFICATE_PASSWORD:?Missing P12 password}"
: "${APPLE_API_KEY:?Missing App Store Connect key ID}"
: "${APPLE_API_ISSUER:?Missing App Store Connect issuer ID}"
: "${APPLE_API_KEY_BASE64:?Missing base64 App Store Connect P8}"
# Keep inherited credentials out of subprocess environments.
export -n APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_BASE64
work=$(mktemp -d)
chain="$work/release.keychain-db"
# codesign resolves signing identities through the user search list even
# when security find-identity can already inspect the file directly.
original=()
while IFS= read -r path; do
  original+=("$path")
done < <(security list-keychains -d user | sed -E 's/^[[:space:]]*"//;s/"$//')
password=$(openssl rand -hex 32)
cleanup() {
  security list-keychains -d user -s "${original[@]}" || true
  security delete-keychain "$chain" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$work/signing.p12"
printf '%s' "$APPLE_API_KEY_BASE64" | base64 -D > "$work/AuthKey.p8"
unset APPLE_CERTIFICATE APPLE_API_KEY_BASE64
security create-keychain -p "$password" "$chain"
security list-keychains -d user -s "$chain" "${original[@]}"
security set-keychain-settings -lut 7200 "$chain"
security unlock-keychain -p "$password" "$chain"
security import "$work/signing.p12" -k "$chain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
unset APPLE_CERTIFICATE_PASSWORD
rm -f "$work/signing.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$chain" >/dev/null
identity=$(security find-identity -v -p codesigning "$chain" | awk '/"Developer ID Application:/{print $2}')
[[ "$identity" =~ ^[0-9A-Fa-f]{40}$ ]] || { echo "Expected one Developer ID Application identity"; exit 1; }
security find-identity -v -p codesigning | grep -F "$identity" >/dev/null || {
  echo "Developer ID missing from the user keychain search list"; exit 1
}
notarize() {
  echo "Submitting $(basename "$1") for notarization"
  xcrun notarytool submit "$1" --key "$work/AuthKey.p8" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$work/status.json"
  status=$(plutil -extract status raw "$work/status.json")
  echo "Notarization status: $status"
  [[ "$status" == Accepted ]]
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}
app="target/release/bundle/macos/Whisper Meeting Assistant.app"
out=release-artifacts
mkdir -p "$out"
dmg="$out/Whisper-Meeting-Assistant-arm64.dmg"
codesign --force --sign "$identity" --options runtime --timestamp \
  --entitlements apps/desktop/src-tauri/Entitlements.plist "$app"
codesign --verify --strict --deep "$app"
python3 apps/desktop/scripts/check-release.py "$app"
ditto -c -k --keepParent "$app" "$work/app.zip"
notarize "$work/app.zip" "$app"
spctl --assess --type execute --verbose "$app"
tar -czf "$out/Whisper-Meeting-Assistant.app.tar.gz" -C "$(dirname "$app")" "$(basename "$app")"
bash apps/desktop/scripts/package-dmg.sh "$app" "$dmg"
codesign --force --sign "$identity" --timestamp "$dmg"
notarize "$dmg" "$dmg"
codesign --verify --strict "$dmg"
spctl --assess --type open --context context:primary-signature --verbose "$dmg"
