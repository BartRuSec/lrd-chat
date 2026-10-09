# LRD Chat Project Conventions

## JavaScript/TypeScript

### Arrow Functions

**All functions as arrow functions** — recommended in all contexts:

```typescript
// ✅ Good
const handleClick = () => { ... }
const addMessage = async (message) => { ... }
const useChat = () => { ... }

// ❌ Avoid
function handleClick() { ... }
const addMessage = function(message) { ... }
```

### TypeScript

- **Strict mode**: `strict: true` in `tsconfig.base.json`
- **Module resolution**: `module: "ESNext"`, `moduleResolution: "bundler"`
- **Target**: `ES2020`
- **Explicit types**: explicit types for params and return types
- **Interfaces vs Types**: prefer `interface` for public API, `type` for unions/intersections

```typescript
// ✅ Good
interface ChatState {
  turns: Map<string, TurnState>;
  sendMessage: (content: string, attachments?: FileData[]) => Promise<void>;
}

// ❌ Avoid
type ChatState = {
  turns: Map<string, TurnState>;
  sendMessage: (content: string, attachments?: FileData[]) => Promise<void>;
}
```

### Naming Conventions

- **Files**: `camelCase.ts` (stores, hooks, utils), `PascalCase.tsx` (components)
- **Components**: PascalCase with descriptive names (ChatWindow, MessageBubble)
- **Stores**: `use*Store` prefix (useChatStore, useSessionStore)
- **Hooks**: `use*` prefix (useChat, useSessions)
- **Functions**: camelCase with verb (createSession, sendMessage)
- **Constants**: UPPER_CASE for global constants, camelCase for local

## React

### Atomic Design Tiers

**Always follow Atomic Design** for GUI components — create new components in the correct tier, and only higher tiers compose lower tiers (never the reverse). The canonical tier guide and the full catalog live in `packages/gui/COMPONENTS.md` — consult it before adding a new component and reuse existing components first.

```typescript
// ✅ Good — a molecule composes atoms
const SessionRow: React.FC<SessionRowProps> = ({ session, isActive, isGenerating, isBackgroundGenerating, hasPendingResponse, onSelect, onRename, onDelete }) => (
  <ListItemButton selected={isActive} onClick={() => onSelect(session.id)}>
    <MarqueeTitle name={session.name} isHovered={hovered} />
    <SessionBadges isActiveGenerating={isGenerating} isBackgroundGenerating={isBackgroundGenerating} hasPendingResponse={hasPendingResponse} />
  </ListItemButton>
);

// ❌ Avoid — an atom importing a molecule (upward composition)
// ❌ Avoid — duplicating a component that already exists in the catalog
```

### Functional Components

**All components as functions** with `React.FC`:

```typescript
// ✅ Good
const MessageBubble: React.FC<MessageBubbleProps> = ({ message, isStreaming }) => {
  return <Box>...</Box>;
}

// ❌ Avoid
class MessageBubble extends React.Component { ... }
```

### TypeScript Interfaces for Props

**Explicit interfaces for props**:

```typescript
// ✅ Good
interface ChatInputProps {
  onSend: (text: string) => void;
  disabled?: boolean;
}

// ❌ Avoid
const ChatInput = (props: any) => { ... }
```

### React Patterns

- **useState** for local component state
- **useEffect** for side effects (loading sessions, scroll)
- **useRef** for DOM references (scroll-to-bottom)
- **React.StrictMode** in `main.tsx`
- **ErrorBoundary** as class component

```typescript
// ✅ Good pattern
const ChatWindow: React.FC = () => {
  const messagesEndRef = React.useRef<HTMLDivElement>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  
  React.useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);
  
  return <Box ref={messagesEndRef}>...</Box>;
}
```

### Hooks

- **Selectors from stores** wrapped in hooks
- **Each hook** returns structured object with state + actions
- **No custom hooks** for simple state (use useState directly)
- **Backend-owned data is a hook, never a store**: read it with a hook that fetches on mount and refetches on the main process's `data:changed` broadcast (plain `useState` for single-consumer data — `useSettings`, `useMcp`, `useCategories`, `useConnection`; a TanStack Query where several components share it or a switch must not flash empty — `useSessions`, `useMessages`). Mutations are awaited IPC calls that patch nothing locally; zustand holds GUI-owned state only.

```typescript
// ✅ Good
export const useChat = () => {
  const turns = useChatStore(s => s.turns);
  const sendMessage = useChatStore(s => s.sendMessage);
  return { turns, sendMessage };
}
```

### Autosave-on-Blur + Field Validation (Settings)

Settings fields persist on **blur**, not via a Save button — immediate, no debounce, and **all-or-nothing**: `handleSaveOnBlur()` validates every guarded field first and persists nothing unless all of them pass. Invalid fields get a red border through the MUI `TextField` `error` prop (which yields `aria-invalid="true"` plus `helperText`) — never custom CSS. Which fields are guarded and why, see [ARCHITECTURE.md](ARCHITECTURE.md#settings-blur-autosave).

```typescript
const handleSaveOnBlur = () => {
  const { allValid, errors } = validateAllSettings(localEndpoint, localMaxTokens);
  if (!allValid) {
    setFieldErrors(errors);   // red borders; nothing persisted
    return;
  }
  setFieldErrors({ endpoint: false, maxTokens: false });
  updateSetting('apiEndpoint', normalizeEndpoint(localEndpoint));
  // ...remaining fields
};
```
## MUI (Material-UI)

### MUI Components Only

**Use MUI where possible** — do not create custom CSS when MUI suffices:

```typescript
// ✅ Good
<Box sx={{ display: 'flex', gap: 2 }}>
  <Button variant="contained">Save</Button>
  <TextField label="Name" />
</Box>

// ❌ Avoid
<div style={{ display: 'flex', gap: '8px' }}>
  <button style={{ background: '#1976d2', color: 'white' }}>Save</button>
</div>
```

### Theme

- **Custom theme** in `packages/gui/src/theme.ts`
- **Dark mode default**: `palette.mode: 'dark'`
- **Component overrides** in `components: { MuiButton: { styleOverrides: ... } }`

### Styling

- **sx prop** for inline styling
- **theme.breakpoints** for responsive
- **useMediaQuery** for mobile detection

```typescript
// ✅ Good
<Box sx={{
  width: { xs: '100%', sm: 280 },
  borderRight: '1px solid',
  borderColor: 'divider',
  backgroundColor: 'background.default',
}}>
```

### MUI Patterns

- **AppBar/Toolbar** for header
- **Box** instead of div (with sx prop)
- **Paper** for chat bubbles
- **Dialog** for confirmations
- **`uiStore.showToast()`** for notifications (one queue, rendered by `ToastHost`)
- **LinearProgress** for streaming indicator
- **Autocomplete** for model selector
- **Slider** for temperature control
- **IconButton** for actions (send, delete, edit)
- **List/ListItem** for session list

## Zustand

### Store Patterns

- **create<State>()** pattern with typed interfaces
- **Selectors** for granular re-renders
- **main-owned settings are NOT in zustand** — they are read through `useSettings` (per-component state: fetch `settings:get` on mount, re-fetch on the main process's `data:changed` broadcast, no initial values, no optimistic patching, every write round-trips); the connection state is the `useConnection` hook. Other main-owned data (MCP, categories) is **not** a store either — plain hooks (`useMcp` / `useCategories`) the main process's `data:changed` broadcast re-fetches; the session list and the per-session message list are TanStack Queries (`useSessions` / `useMessages`) invalidated by the same broadcast (see `docs/ARCHITECTURE.md` → Zustand Stores). `sessionStore` holds only navigation (`activeSessionId`, `pendingSessionId`)
- **getState() calls** for cross-store reads

```typescript
// ✅ Good
export const useChatStore = create<ChatState>((set, get) => ({
  turns: new Map(),
  
  putTurn: (sessionId: string, turn: TurnState | null) => {
    set((state) => {
      const turns = new Map(state.turns);
      if (turn) turns.set(sessionId, turn);
      else turns.delete(sessionId);
      return { turns };
    });
  },
  
  sendMessage: async (content) => {
    const activeSessionId = useSessionStore.getState().activeSessionId;
    if (!activeSessionId) return;
    // ... logic
  },
}));

// ✅ Good selector usage
const turns = useChatStore(s => s.turns);
const sendMessage = useChatStore(s => s.sendMessage);
```

### Store Naming

- **use*Store** prefix (useChatStore, useSessionStore)
- **State interface** without prefix (ChatState, SessionState)
- **Default export** for store

## Electron

### IPC Patterns

- **ipcMain.handle** for invoke (returns value)
- **ipcMain.on** for streaming events (send)
- **ipcRenderer.invoke** for handlers
- **ipcRenderer.on** for streaming with cleanup

```typescript
// ✅ Good IPC pattern
// Main
ipcMain.handle('session:create', (_event, name, model) => {
  return db.createSession({ id: crypto.randomUUID(), name, model });
});

// Preload
createSession: (name, model) =>
  ipcRenderer.invoke('session:create', name, model),

// GUI — through eventsChannel(), never window.electron directly
const session = await eventsChannel().createSession('Chat', 'model');
```

### Preload

- **contextBridge.exposeInMainWorld** for API exposure
- **No require()** in renderer
- **Explicit types** for exposed methods

## Testing

Conventions for writing tests — colocation, store-test rules, the mock E2E profile — live in [TESTING.md](TESTING.md).

## Error Handling

- **try/catch** for async operations
- **Error boundaries** for React tree
- **`uiStore.showToast()`** for user-facing errors — one queue rendered by the single `ToastHost`. Never a component-local `Snackbar` or a drilled `onError` callback
- **Console.error** for dev debugging
- **Explicit error types** in IPC handlers

```typescript
// ✅ Good error handling
try {
  const session = await db.createSession(data);
  return session;
} catch (error) {
  throw new Error(`Failed to create session: ${error}`);
}
```

## Database

### SQLite Patterns

- **Singleton** via `getDb()`
- **WAL mode** for concurrency
- **Foreign keys** enabled
- **Prepared statements** for parameters
- **Transactions** for batch operations

```typescript
// ✅ Good
const db = getDb();
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const stmt = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)');
stmt.run(id, sessionId, role, content, createdAt);
```

### Schema Migrations

Every schema change touches **both** of these, in the same commit — never one without the other:

1. A new file under `packages/electron/src/db/migrations/` (e.g. `000N-add-thing.ts`), registered in `migrations/index.ts`. This is what carries an **existing** installation forward (`ALTER TABLE`, backfills, etc).
2. The identical end state applied directly to `BASE_SCHEMA_SQL` in `packages/electron/src/db/schema/baseSchema.ts`, with `BASE_VERSION` bumped to match the new migration's version.

`baseSchema.ts` is **not** frozen — it is kept always current, squashed forward every time a migration lands. This is deliberate: without it, a fresh install years into the product's life would have to replay every historical migration in sequence just to reach today's schema. With it, a fresh install (`user_version = 0`) executes one up-to-date `CREATE TABLE ...` and needs zero migrations to catch up — `migrate.ts` already supports this without any code change (fresh install: exec base schema → `user_version = BASE_VERSION` → the migration loop for `version > current` comes up empty, since the base is already current).

**Invariant:** `BASE_VERSION` must never be bumped higher than what `BASE_SCHEMA_SQL` actually contains — do that and fresh installs silently skip a real change. `packages/electron/src/db/db.test.ts` (`MIGRATIONS registry — invariants`) asserts `BASE_VERSION` always equals the newest migration's version, so a mismatch fails CI rather than shipping.