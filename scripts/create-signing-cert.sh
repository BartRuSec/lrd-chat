#!/usr/bin/env bash
# Generates the self-signed code-signing certificate used for macOS builds
# (see scripts/mac-sign.cjs) and imports it into the login keychain.
# Run ONCE: every build signed with it has the same identity, so macOS
# permissions (Local Network, safeStorage keychain access) survive updates.
# A new certificate means a new identity, so this refuses to overwrite one.
#
# Output (outside the repo, never commit it): $OUT_DIR/lrd-chat-signing.p12,
# password.txt and cert.pem. For CI store base64 of the .p12 and its password
# as the secrets MAC_SIGN_P12_BASE64 and MAC_SIGN_P12_PASSWORD.
set -euo pipefail

NAME="${CERT_NAME:-BartRuSec}"
EMAIL="${CERT_EMAIL:-36403702+BartRuSec@users.noreply.github.com}"
URL="${CERT_URL:-https://github.com/BartRuSec/lrd-chat}"
OUT_DIR="${OUT_DIR:-$HOME/.lrd-chat-signing}"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"
cd "$OUT_DIR"

if [ -f lrd-chat-signing.p12 ]; then
  echo "lrd-chat-signing.p12 already exists in $OUT_DIR — refusing to overwrite." >&2
  exit 1
fi

openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -sha256 \
  -subj "/CN=$NAME/emailAddress=${EMAIL//+/\\+}" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "subjectAltName=email:$EMAIL,URI:$URL" \
  -keyout key.pem -out cert.pem 2>&1 | grep -v '^[.+*]*$' || true
[ -s cert.pem ] || { echo 'openssl failed to create the certificate' >&2; rm -f key.pem; exit 1; }

PASS="$(openssl rand -base64 24)"
printf '%s' "$PASS" > password.txt
EXPORT_FLAGS=()
# OpenSSL 3+ needs -legacy for a .p12 that macOS `security import` can read.
if openssl pkcs12 -help 2>&1 | grep -q -- '-legacy'; then EXPORT_FLAGS=(-legacy); fi
openssl pkcs12 -export "${EXPORT_FLAGS[@]}" -inkey key.pem -in cert.pem \
  -name "$NAME" -passout "pass:$PASS" -out lrd-chat-signing.p12
rm -f key.pem
chmod 600 lrd-chat-signing.p12 password.txt cert.pem

security import lrd-chat-signing.p12 -k "$HOME/Library/Keychains/login.keychain-db" \
  -P "$PASS" -T /usr/bin/codesign >/dev/null

echo "Imported \"$NAME\" into the login keychain."
echo "SHA-1: $(openssl x509 -in cert.pem -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)"
echo "Files: $OUT_DIR"
