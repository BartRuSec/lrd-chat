# Agent: State — Yet Another AI Chat

## Rola
Zbudować warstwę stanu aplikacji: Zustand stores, custom hooks, SQLite client.

## Zadania

1. **SQLite client** (`packages/gui/src/db/client.ts`)
    - Inicjalizacja bazy w `~/Library/Application Support/lrd-chat/lrd-chat.db`
   - CRUD dla sessions, messages, attachments
   - Transakcje dla operacji atomowych

2. **Zustand stores**
   - `packages/gui/src/stores/sessionStore.ts` — lista sesji, create, delete, rename, switch
   - `packages/gui/src/stores/chatStore.ts` — wiadomości sesji, addMessage, streaming
   - `packages/gui/src/stores/settingsStore.ts` — API endpoint, system prompt, temperature, model
   - `packages/gui/src/stores/uiStore.ts` — sidebar open/close, theme, selectedModel

3. **Custom hooks**
   - `packages/gui/src/hooks/useSessions.ts` — CRUD sesji
   - `packages/gui/src/hooks/useChat.ts` — wysyłanie wiadomości, streaming response
   - `packages/gui/src/hooks/useSettings.ts` — odczyt/aktualizacja ustawień

4. **Types** (`packages/gui/src/types/index.ts`)
   - Session, Message, Attachment, Model, Settings, Theme

## Baza danych SQLite

```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  model TEXT NOT NULL,
  system_prompt TEXT,
  created_at INTEGER,
  updated_at INTEGER
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER
);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT REFERENCES messages(id),
  filename TEXT,
  mime_type TEXT,
  data BLOB,
  size INTEGER
);
```

## Zasady

- Arrow functions everywhere
- Zustand z `persist` middleware dla settingsStore
- SQLite client jako singleton
- Error handling w każdej operacji DB
- TypeScript strict types

## Output

Po wykonaniu:
- `tsc --noEmit` przechodzi
- `pnpm test` — wszystkie testy jednostkowe przechodzą
- SQLite client testowany z in-memory database
