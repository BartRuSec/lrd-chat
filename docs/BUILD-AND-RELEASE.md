# Build And Release

## Development

Install Node 22 and pnpm, then run `pnpm install` and `pnpm dev`. `pnpm build` compiles the Electron main process, preload, and renderer without publishing anything.

## Icons

The source of truth is `packages/electron/assets/icons/source.svg`. Run `pnpm icons:generate` after changing it, then `pnpm icons:validate`. Generated PNG, ICO, and ICNS files are tracked so a fresh checkout can package on any supported runner.

## Local Packaging

Run `pnpm package:platform` for the current platform. To select a target explicitly, run `pnpm build:release` followed by `pnpm exec electron-builder --config packages/electron/electron-builder.yml --mac`, `--win`, or `--linux`. Output is written to `release/`.

## Versioning And Tags

Update the root `package.json` version, run the validation suite, commit the change, and create a tag such as `v0.2.0`. Pushing a `v*` tag starts native macOS, Windows, and Linux packaging and attaches the artifacts to the GitHub release.

## CI Secrets

Unsigned builds work without secrets. Release signing can use `WINDOWS_CERTIFICATE_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`, `MACOS_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. Keep these secrets in GitHub Actions secrets and omit them for local unsigned builds.

## Artifacts And Smoke Tests

Expected artifacts are macOS `.dmg` and `.zip`, Windows NSIS `.exe` and portable `.exe`, and Linux `.AppImage` and `.deb`. Install each native artifact, launch the app, verify the renderer logo, the quit-on-close behavior (closing the window quits the app), and a basic chat/settings flow. Linux desktop launchers should show the generated icon.

## Rollback

Delete or mark a bad GitHub release, fix the version or build inputs, increment the version, and push a new `v*` tag. Never reuse a published tag unless the release has been explicitly deleted and all consumers understand the replacement.
