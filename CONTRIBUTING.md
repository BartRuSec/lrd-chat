# Contributing

Thanks for your interest in LRD Chat.

1. Fork and branch from `develop` (`feature/...` or `fix/...`). `main` only receives releases.
2. Read [AGENTS.md](AGENTS.md) (repo map, conventions) and the relevant page in [docs/](docs/).
3. Install with `pnpm install` (Node 24, pnpm 10) and run the app with `pnpm dev`.
4. Before opening a pull request, the gate must pass:
   ```bash
   pnpm lint && pnpm typecheck && pnpm test && pnpm build
   ```
   Run `pnpm e2e` too when you touch the renderer.
5. Keep commits focused and use short, Conventional-style messages (`feat: …`, `fix: …`, `docs: …`, `chore: …`).
6. Update the affected documentation in the same pull request. Documentation is English-only.
7. Open the pull request against `develop`.

Bug reports and feature ideas are welcome as GitHub issues.
