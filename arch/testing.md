# Agent: Testing — Yet Another AI Chat

## Rola
Zbudować warstwę testową: Vitest unit tests + Playwright E2E tests.

## Zadania

1. **Vitest config** (`packages/gui/vitest.config.ts`)
   - Environment: jsdom
   - Setup: @testing-library/jest-dom
   - Coverage threshold: 80%

2. **State tests** (`packages/gui/src/stores/*.test.ts`)
   - sessionStore.test.ts — create, delete, rename, switch session
   - chatStore.test.ts — addMessage, streaming, clear
   - settingsStore.test.ts — update settings, persist
   - uiStore.test.ts — toggle sidebar, change theme

3. **SQLite client tests** (`packages/gui/src/db/client.test.ts`)
   - In-memory database
   - CRUD operations
   - Transaction rollback on error
   - Attachment BLOB handling

4. **Component tests** (`packages/gui/src/components/*.test.tsx`)
   - Sidebar — render, create session, delete session
   - ChatWindow — render messages, auto-scroll
   - MessageBubble — user vs assistant styles
   - ChatInput — submit, file upload trigger

5. **Playwright E2E** (`packages/electron/e2e/`)
   - `basic-chat.spec.ts` — open app, send message, receive response
   - `sessions.spec.ts` — create, switch, delete session
   - `settings.spec.ts` — open settings, change API endpoint
   - `tray.spec.ts` — minimize to tray, context menu

## Testy do napisania

### Unit (Vitest)
- [ ] sessionStore.createSession()
- [ ] sessionStore.deleteSession()
- [ ] sessionStore.renameSession()
- [ ] chatStore.addMessage()
- [ ] chatStore.streamResponse()
- [ ] settingsStore.update()
- [ ] SQLite: createSession, deleteSession, addMessage, getMessages
- [ ] Component: Sidebar render
- [ ] Component: MessageBubble user/assistant
- [ ] Component: ChatInput submit

### E2E (Playwright)
- [ ] App launches
- [ ] Send message → receive streaming response
- [ ] Create new session
- [ ] Switch between sessions
- [ ] Delete session
- [ ] System tray minimize

## Zasady

- Arrow functions everywhere
- Testy pisane przed implementacją (TDD mindset) — ale tutaj po
- Mockować IPC w testach GUI
- In-memory SQLite w testach
- Playwright testuje pełny Electron app

## Output

Po wykonaniu:
- `pnpm test` — 100% testów przechodzi
- Coverage > 80%
- Playwright E2E przechodzi
