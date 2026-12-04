// electron-builder `afterPack` hook: signs the macOS app with our own
// identity instead of Electron's stock ad-hoc signature (identifier
// "Electron"). Builds run with CSC_IDENTITY_AUTO_DISCOVERY=false because the
// project has no Apple Developer certificate.
//
// macOS ties the Local Network permission and the safeStorage keychain item
// to the code identity. With the stock signature the app shares Electron's
// identity and LAN requests (e.g. an http:// MCP server) fail with
// EHOSTUNREACH even though the toggle in System Settings is on.
//
// MAC_SIGN_IDENTITY: name or SHA-1 of the self-signed "BartRuSec" certificate
// (scripts/create-signing-cert.sh; CI imports it from a secret). It gives a
// stable identity across builds, so granted permissions survive updates.
// Without it we fall back to ad-hoc ("-"), whose identity changes every build
// (forks, builds on a machine without the certificate). When the variable is
// unset the hook also looks for a "BartRuSec" identity in the keychain, so a
// plain `pnpm package:mac` on the maintainer's Mac keeps the stable identity.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

/** SHA-1 of a "BartRuSec" code-signing identity in the keychain search list, if any. */
const findLocalIdentity = () => {
  try {
    const out = execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' });
    return /^\s*\d+\) ([0-9A-F]{40}) "BartRuSec"/m.exec(out)?.[1];
  } catch {
    return undefined;
  }
};

exports.default = async function macSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // A real signing identity (CSC_NAME / CSC_LINK) is applied by
  // electron-builder right after this hook; signing first would be overwritten.
  if (process.env.CSC_NAME || process.env.CSC_LINK) return;
  const identity = process.env.MAC_SIGN_IDENTITY || findLocalIdentity() || '-';
  console.log(
    identity === '-'
      ? '  • mac-sign: no BartRuSec certificate found (MAC_SIGN_IDENTITY unset) — signing ad-hoc; the app identity will change with every build'
      : `  • mac-sign: signing with identity ${identity}`,
  );
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const entitlements = path.join(context.packager.projectDir, 'packages/electron/entitlements.mac.plist');
  // No --deep: --identifier would be applied to nested helpers too. They stay
  // signed as shipped; the bundle seal covers them.
  execFileSync(
    'codesign',
    ['--force', '--sign', identity, '--identifier', context.packager.appInfo.id, '--entitlements', entitlements, appPath],
    { stdio: 'inherit' },
  );
  execFileSync('codesign', ['--verify', '--verbose=2', appPath], { stdio: 'inherit' });
};
