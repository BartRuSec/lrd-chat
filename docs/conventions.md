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
  messages: Message[];
  isLoading: boolean;
  sendMessage: (content: string) => Promise<Message>;
}

// ❌ Avoid
type ChatState = {
  messages: Message[];
  isLoading: boolean;
  sendMessage: (content: string) => Promise<Message>;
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

```typescript
// ✅ Good
export const useChat = () => {
  const messages = useChatStore(s => s.messages);
  const sendMessage = useChatStore(s => s.sendMessage);
  return { messages, sendMessage };
}
```

### Autosave-on-Blur + Field Validation (Settings)

The Settings dialog **autosaves on field blur** (focus loss) instead of a Save button (`packages/gui/src/components/organisms/SettingsPanel.tsx`):

- **Trigger**: each field's `onBlur`. **Immediate / synchronous** — no debounce.
- **All-or-nothing**: `handleSaveOnBlur()` runs `validateAllSettings(...)` (`packages/gui/src/utils/settingsValidation.ts`); if any guarded field (`apiEndpoint` URL, `maxTokens` int `>= 1`, unbounded above) is invalid the whole save is blocked and offending fields get a red border, and nothing is persisted until every field is valid.
- **Red border**: MUI `TextField` `error` prop → `aria-invalid="true"` + `helperText` (no custom CSS).
- **Save button removed**; **Reset** kept (clears error flags).

```typescript
// All-or-nothing blur save (no debounce)
const handleSaveOnBlur = () => {
  const { allValid, errors } = validateAllSettings(localEndpoint, localMaxTokens);
  if (!allValid) {
    setFieldErrors(errors);   // red borders; nothing persisted
    return;
  }
  setFieldErrors({ endpoint: false, maxTokens: false });
  updateSetting('apiEndpoint', normalizeEndpoint(localEndpoint));
  if (apiKey) updateSetting('apiKey', localApiKey);  // race guard
  updateSetting('systemPrompt', localSystemPrompt);
  updateSetting('maxTokens', localMaxTokens);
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
  borderRight: '1px solid #333',
  backgroundColor: '#181818',
}}>
```

### MUI Patterns

- **AppBar/Toolbar** for header
- **Box** instead of div (with sx prop)
- **Paper** for chat bubbles
- **Dialog** for confirmations
- **Snackbar/Alert** for notifications
- **LinearProgress** for streaming indicator
- **Autocomplete** for model selector
- **Slider** for temperature control
- **IconButton** for actions (send, delete, edit)
- **List/ListItem** for session list

## Zustand

### Store Patterns

- **create<State>()** pattern with typed interfaces
- **Selectors** for granular re-renders
- **persist middleware** for settingsStore
- **getState() calls** for cross-store reads

```typescript
// ✅ Good
export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  isLoading: false,
  
  sendMessage: async (content) => {
    const activeSessionId = useSessionStore.getState().activeSessionId;
    if (!activeSessionId) return;
    
    set({ isLoading: true });
    // ... logic
    set({ isLoading: false });
  },
}));

// ✅ Good selector usage
const messages = useChatStore(s => s.messages);
const isLoading = useChatStore(s => s.isLoading);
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

// GUI
const session = await window.electron.createSession('Chat', 'model');
```

### Preload

- **contextBridge.exposeInMainWorld** for API exposure
- **No require()** in renderer
- **Explicit types** for exposed methods

## Testing

### Vitest

- **Environment**: `jsdom` for GUI, `node` for Electron
- **globals**: `true` (access to `describe`, `it`, `expect`)
- **setupFiles**: `./src/test/setup.ts` (jest-dom, localStorage mock)

### Testing Library

- **render** for components
- **renderHook + act()** for stores
- **screen + fireEvent** for interactions
- **@testing-library/jest-dom** for matchers (`toBeInTheDocument`)

```typescript
// ✅ Good component test
describe('MessageBubble', () => {
  it('renders message content', () => {
    render(<MessageBubble message={mockMessage} />);
    expect(screen.getByText('Hello')).toBeInTheDocument();
  });
});

// ✅ Good store test
describe('chatStore', () => {
  it('adds message', () => {
    renderHook(() => useChatStore(s => s.addMessage), {
      wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter>
    });
    // ... assertions
  });
});
```

### Playwright E2E

- **testDir**: `./e2e`
- **testMatch**: `**/*.spec.ts`
- **Workers**: `1` (sequential)
- **Timeout**: `120000ms`
- **CDP** for real Electron tests
- **Real IPC gate**: probes `http://localhost:8000/v1/models` (OpenAI-compatible endpoint, not LM Studio on `:1234`)

### Test Mocking Conventions

- **Copy-semantics mocks for async store tests** — Unit tests for store async logic (especially `chatStore` methods that read from `db` and write to `generatingSessions`) must use **copy-semantics mocks** (`.slice()` + async delay) to mirror real IPC deserialization. Direct reference sharing in mocks causes tests to pass that would fail in production due to IPC serialization boundaries.
- **StrictMode double-mount awareness** — `recoverInterruptedGenerations` uses single-flight coalescing (`recoveryInFlight` promise) to prevent duplicate markers under StrictMode double-mount. Tests that verify recovery behavior must account for this: concurrent double-invocation should result in exactly ONE marker + ONE `addMessage` call.
- **Stale closure tests must use setState** — When testing stream handlers that read `activeSessionId` via `useSessionStore.getState()`, set state via `useSessionStore.setState()` (not just mock return values) because the callbacks call `getState()` directly on each invocation.
- **Frozen mock state** — mocks must be mutable so assertions can verify state changes after timer advancement.

## File Organization

### Packages

```
packages/
├── electron/
│   ├── src/
│   │   ├── main.ts        # Entry point
│   │   ├── preload.ts     # contextBridge
│   │   ├── types.ts       # Shared types
│   │   ├── ipc/           # IPC handlers
│   │   └── db/            # SQLite
│   └── package.json
└── gui/
    ├── src/
    │   ├── main.tsx       # Entry point
    │   ├── App.tsx        # Main app
    │   ├── components/    # React components
    │   ├── stores/        # Zustand stores
    │   ├── hooks/         # Custom hooks
    │   ├── types/         # Shared types
    │   └── test/          # Test setup
    └── package.json
```

### Test Files

- **Unit tests**: `*.test.ts` next to source (stores, hooks, IPC)
- **Component tests**: `*.test.tsx` next to components
- **E2E tests**: `e2e/*.spec.ts` in separate directory

## Error Handling

- **try/catch** for async operations
- **Error boundaries** for React tree
- **Snackbar/Alert** for user-facing errors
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

## Security

- **contextIsolation: true** — renderer isolated
- **nodeIntegration: false** — renderer without Node
- **sandbox: false** — required for preload
- **contextBridge** — only way to expose API
- **No eval()** in renderer
- **No inline scripts** in HTML
