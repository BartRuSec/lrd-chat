# Agent: Electron — Yet Another AI Chat

## Rola
Zbudować Electron main process: system tray, IPC handlers, SQLite integration.

## Zadania

1. **Main process** (`packages/electron/src/main.ts`)
   - Create BrowserWindow (hidden, GUI loaduje się przez preload)
   - System tray (minimize to tray, context menu)
   - App lifecycle (ready, quit, before-quit)
   - SQLite database path: `~/Library/Application Support/lrd-chat/lrd-chat.db`

2. **Preload** (`packages/electron/src/preload.ts`)
   - contextBridge eksporty
   - Typy dla ElectronAPI

3. **IPC Handlers** (`packages/electron/src/ipc/`)
   - `sessions.ts` — create, delete, rename, getAll, getOne
   - `messages.ts` — getMessages, addMessage, regenerate
   - `ai.ts` — sendMessage (streaming z LM Studio), getModels
   - `files.ts` — addAttachment, getFile, openFilePicker
   - `app.ts` — minimizeToTray, quit

4. **electron-builder config** (`packages/electron/electron-builder.yml`)
   - macOS target: dmg + zip
   - Icon, category: public.app-category.utilities
   - App ID: com.lrdchat.app

5. **package.json dla electron**
   - main: dist/main.js
   - build script: tsc
   - dev script: tsc && electron .
   - build:app script: electron-builder --mac

## IPC API

```typescript
interface ElectronAPI {
  createSession: (name: string, model: string, systemPrompt?: string) => Promise<Session>
  deleteSession: (id: string) => Promise<void>
  renameSession: (id: string, name: string) => Promise<void>
  getSession: (id: string) => Promise<Session | null>
  getAllSessions: () => Promise<Session[]>
  getMessages: (sessionId: string) => Promise<Message[]>
  sendMessage: (sessionId: string, content: string, attachments?: Attachment[]) => AsyncIterable<string>
  regenerateResponse: (messageId: string) => AsyncIterable<string>
  addAttachment: (messageId: string, file: FileData) => Promise<void>
  getFile: (attachmentId: string) => Promise<{ data: Uint8Array; mime: string }>
  getAvailableModels: () => Promise<Model[]>
  minimizeToTray: () => void
  quit: () => void
}
```

## Zasady

- Arrow functions everywhere
- SQLite używane tylko w main process (nie w preload)
- Streaming przez IPC (chunk po chunk)
- Error handling w każdym handlerze
- Secure contextBridge (tyko potrzebne metody)

## Output

Po wykonaniu:
- `tsc --noEmit` przechodzi
- `pnpm test` — IPC handlers testowane
- Electron app startuje się bez błędów
