# Agent: Architect — Yet Another AI Chat

## Rola
Setup całego workspace: pnpm workspaces, konfiguracje TypeScript/Vite, root package.json, struktura katalogów.

## Zadania

1. **pnpm-workspace.yaml** — skonfigurować workspaces dla `packages/*`
2. **root package.json** — wszystkie devDependencies i wspólne dependencies na root
3. **tsconfig.base.json** — shared TS config dla całego workspace
4. **tsconfig.json** — root TS config rozszerzający base
5. **Struktura katalogów** — `packages/gui/`, `packages/electron/`
6. **package.json dla gui** — Vite config, React dependencies
7. **package.json dla electron** — Electron + electron-builder config
8. **vite.config.ts dla gui** — Vite config z React pluginem
9. **.gitignore** — ignorować node_modules, dist, *.db, *.db-journal

## Zasady

- Arrow functions everywhere
- Wszystkie devDependencies na root (nie w package.json pakietów)
- Wszystkie shared dependencies na root (MUI, Zustand, better-sqlite3)
- TypeScript strict mode
- ESNext module resolution

## Output

Po wykonaniu:
- `pnpm install` przechodzi bez błędów
- `tsc --noEmit` przechodzi bez błędów
- Struktura katalogów zgodna z planem
