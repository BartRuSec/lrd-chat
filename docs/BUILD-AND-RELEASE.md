# Build And Release

## Development

Install Node 24 and pnpm, then run `pnpm install` and `pnpm dev`. `pnpm build` compiles the Electron main process, preload, and renderer without publishing anything.

## Icons

The source of truth is `packages/electron/assets/icons/source.svg`. Run `pnpm icons:generate` after changing it, then `pnpm icons:validate`. Generated PNG, ICO, and ICNS files are tracked so a fresh checkout can package on any supported runner.

## Local Packaging

Run `pnpm package:platform` for the current platform, or `pnpm package` to build all three targets (macOS, Windows, Linux) in one pass. To build a single target explicitly, run `pnpm package:mac`, `pnpm package:win`, or `pnpm package:linux`. Output is written to `release/`.

Note: electron-builder can cross-build Windows and Linux targets from any host, but the macOS target (`--mac`) generally requires running on an actual Mac. `release.yml`'s per-OS CI matrix is what reliably produces all three.

### Why three dependencies live in the root package.json

Electron-builder collects production dependencies from the ROOT `package.json` manifest into the asar, so anything the built main-process bundles `require()` at runtime must be declared there. The only runtime-external packages are `better-sqlite3` (native module, `asarUnpack`ed), `@modelcontextprotocol/sdk` (externalized MCP client), and `@huggingface/transformers` (pulls the `asarUnpack`ed `onnxruntime-node`). Everything else is either rollup-bundled into `dist/main/main.js` / `dist/preload` (AI SDK, winston, … — declared in `packages/electron/`) or renderer-only (React, MUI, zustand, … — declared in `packages/gui/`). Verify after dependency changes with: `grep -oE 'require\("[^"./][^"]*"\)' dist/main/main.js dist/main/embeddingsWorker.js` and confirm each non-Node builtin resolves to a root production dependency.

## Versioning And Tags

Run `pnpm version:bump <patch|minor|major>`. It refuses to run on a dirty working tree, bumps the version in the root, `packages/electron`, and `packages/gui` `package.json` files, runs the `release:verify` gate, then commits (`chore: bump version to X.Y.Z`) and tags (`vX.Y.Z`) locally. Push the branch and the tag yourself (`git push && git push origin vX.Y.Z`) to start the release build — pushing a `v*` tag starts native macOS, Windows, and Linux packaging and attaches the artifacts to the GitHub release.

## CI Secrets

Unsigned builds work without secrets. Release signing can use `WINDOWS_CERTIFICATE_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`, `MACOS_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. macOS builds can also use an optional self-signed certificate through `MAC_SIGN_P12_BASE64` and `MAC_SIGN_P12_PASSWORD` (see `scripts/mac-sign.cjs`); without them the app is signed ad-hoc. Keep these secrets in GitHub Actions secrets and omit them for local unsigned builds. The local `package*` scripts set `CSC_IDENTITY_AUTO_DISCOVERY=false` so electron-builder doesn't try to auto-pick a signing identity from your login keychain (it otherwise scans and reports every certificate there, including expired ones from unrelated projects).

## Artifacts And Smoke Tests

Expected artifacts are macOS `.dmg` and `.zip`, Windows NSIS `.exe` and portable `.exe`, and Linux `.AppImage` and `.deb`. Install each native artifact, launch the app, verify the renderer logo, the quit-on-close behavior (closing the window quits the app), and a basic chat/settings flow. Linux desktop launchers should show the generated icon.

## Rollback

Delete or mark a bad GitHub release, fix the version or build inputs, increment the version, and push a new `v*` tag. Never reuse a published tag unless the release has been explicitly deleted and all consumers understand the replacement.
