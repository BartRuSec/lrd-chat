# LRD Chat Documentation

## Table of Contents

- [README.md](../README.md) — Project overview, quick start, architecture overview
- [docs/user-guide.md](user-guide.md) — User-facing documentation: chat, sessions, settings, background generation
- [docs/architecture.md](architecture.md) — Full architecture, IPC, stores, database, build system
- [docs/conventions.md](conventions.md) — Coding conventions, React, MUI, Zustand, TypeScript
- [docs/testing.md](testing.md) — Unit tests (Vitest), E2E tests (Playwright), patterns
- [docs/commands.md](commands.md) — Command reference, debugging, troubleshooting

## Quick Start

```bash
pnpm install
pnpm dev
```

## Stack

- **Electron** 32.x + **React** 18.x + **MUI** 6.x
- **electron-vite** 5.x + **Vite** 5.x
- **Zustand** 5.x + **better-sqlite3** 11.x
- **TypeScript** 5.6.x + **Vitest** 2.x + **Playwright** 1.60.x

## Model

- **qwen/qwen3.6-27b** — Primary model (default fallback)
- Runs locally against an OpenAI- or Anthropic-compatible backend
