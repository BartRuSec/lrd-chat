# GUI Component Catalog

**How to use (for agents):** read this file first. Find the component you need
by tier and purpose, then open **only that file** (and its test file) instead of
reading the whole `src/components/` tree. All paths are relative to
`packages/gui/src/`.

## Tier guide

- **`atoms/`** — smallest presentational primitives. No (or near-no) dependency
  on other components; a single visual unit. Folder: `components/atoms/`.
- **`molecules/`** — small composites of atoms doing one job (a list of one
  atom type, a form row, a hint). Folder: `components/molecules/`.
- **`organisms/`** — complex, self-contained UI sections that compose
  molecules and may read Zustand stores. Folder: `components/organisms/`.
- **`templates/`** — screen frames that would compose organisms into a full
  page without owning business logic. **Currently unused** in this app
  (single-screen app) — see `components/templates/README.md`.
- **`layouts/`** — app-chrome / cross-cutting layout pieces (top bar, error
  boundary). Folder: `components/layouts/`.
- **`pages/`** — top-level screens. The app's single page is **`src/App.tsx`**,
  kept at the root by convention — see `components/pages/README.md`.

## Atoms (`components/atoms/`)

| Component | File | Purpose | Key props | Consumes / Consumed-by | Test file |
|---|---|---|---|---|---|
| AttachmentChip | `components/atoms/AttachmentChip.tsx` | One file-attachment chip (icon or image preview, truncated name, byte size). | `attachment: AttachmentMeta` | — / `PendingAttachmentChips` | — (none; pre-existing) |
| CopyCodeButton | `components/atoms/CopyCodeButton.tsx` | Copy-to-clipboard button for code blocks (Copy→Check icon, auto-reset after 2 s, `execCommand` fallback). Absolutely positioned top-right; parent must be `position: relative`. | `code: string` | — / `ShikiCodeBlock`, `MarkdownRenderer` (plain streaming block) | `CopyCodeButton.test.tsx` |
| MarqueeTitle | `components/atoms/MarqueeTitle.tsx` | Session-title span that marquee-scrolls while hovered and overflowing. | `name: string`, `isHovered: boolean` | — / `SessionRow` | `MarqueeTitle.test.tsx` |
| SessionBadges | `components/atoms/SessionBadges.tsx` | Per-session streaming badges (gray active / blue background `SyncAltIcon`, pending-response dot). | `isActiveGenerating`, `isBackgroundGenerating`, `hasPendingResponse` | — / `SessionRow` | `SessionBadges.test.tsx` |
| SidebarResizeHandle | `components/atoms/SidebarResizeHandle.tsx` | 4 px `col-resize` drag strip at the right edge of the session column; clamps the drag to 200–420 px before `onWidthChange`. Parent must be `position: relative`. | `currentWidth: number`, `onWidthChange: (width: number) => void` | — / `App` | `SidebarResizeHandle.test.tsx` |
| SettingsSection | `components/atoms/SettingsSection.tsx` | Settings card: title, optional trailing `action`, content children. | `title`, `action?`, `children` | — / `SettingsPanel` sections | `SettingsSection.test.tsx` |
| ShikiCodeBlock | `components/atoms/ShikiCodeBlock.tsx` | Syntax-highlighted code block (Shiki, grammars loaded on demand, plain-`<pre>` fallback) with a `CopyCodeButton` copy-to-clipboard action. Supports any bundled Shiki language (incl. its aliases); unknown labels fall back to plain text. | `code`, `lang` | `CopyCodeButton` / `MarkdownRenderer` | `ShikiCodeBlock.test.tsx` |
| StreamingIndicator | `components/atoms/StreamingIndicator.tsx` | Animated thinking / generating indicator (inline dots + optional label). | `thinking?`, `generating?`, `backgroundGenerating?` | — / `ChatWindow` | `StreamingIndicator.test.tsx` |
| ToolCallChip | `components/atoms/ToolCallChip.tsx` | One tool-call chip with expandable args/result and a "show full" toggle. | `toolCall: ToolBlock`, `isExpanded`, `isFullyShown`, `onToggle`, `onShowFull` | — / `ToolCallList` | `ToolCallChip.test.tsx` |
| ArtifactRow | `components/atoms/ArtifactRow.tsx` | One artifact row: chip, size, "Save as…" / "Attach" actions. | `artifact`, `isBusy`, `onSave`, `onAttach` | — / `ArtifactList` | `ArtifactRow.test.tsx` |
| ChatBubble | `components/atoms/ChatBubble.tsx` | The bubble shell: geometry, colors, label/time header. Shared so the live answer does not change shape when it is persisted. | `variant: 'user'\|'assistant'`, `label`, `time?`, `children` | — / `MessageBubble`, `AssistantTurn` | — (covered via its consumers) |

## Molecules (`components/molecules/`)

| Component | File | Purpose | Key props | Consumes / Consumed-by | Test file |
|---|---|---|---|---|---|
| ArtifactList | `components/molecules/ArtifactList.tsx` | List of `ArtifactRow` for one turn; renders `null` when empty. | `artifacts: ArtifactEvent[]` | `ArtifactRow`, `chatStore` (staging only) / `AssistantTurn` | `ArtifactList.test.tsx` |
| AssistantTurn | `components/molecules/AssistantTurn.tsx` | The live answer bubble — one container from send until the turn settles, holding the MCP tool chips, produced files and the streaming text. | `turn: TurnState` | `ChatBubble`, `MarkdownRenderer`, `ToolCallList`, `ArtifactList` / `MessageList` | `AssistantTurn.test.tsx` |
| ChatInput | `components/molecules/ChatInput.tsx` | Composer: auto-growing textarea, attach button, send/stop, pending-attachment chip row (reads `chatStore` for files/state). A send failure raises a toast itself. Also consumes `chatStore.composerDraft` (a `MessageBubble` revert sets it — `{ text, id }`, the id guarding against two reverts with identical text): applies `text` to the textarea and focuses it whenever `id` changes, tracked in local state (never written back to the store). | `isStreaming?`, `onStop?` | `PendingAttachmentChips`, `chatStore`, `uiStore` / `ChatWindow` | `ChatInput.test.tsx` |
| CollapsedSessionList | `components/molecules/CollapsedSessionList.tsx` | The icon-strip list for the COLLAPSED sessions column: one `ChatIcon` `IconButton` per session (tooltip = session name, primary color = active session, 6 px generating dot top-right). Renders `null` when empty. | `sessions: Session[]`, `activeSessionId: string | null`, `isGenerating: (id) => boolean`, `onSelect: (id) => void` | `ChatIcon`, `Session` type / `Sidebar` | `CollapsedSessionList.test.tsx` |
| ConnectionHint | `components/molecules/ConnectionHint.tsx` | "Not connected to the AI backend" hint with Open Settings / Retry. | `onOpenSettings`, `onRetry` | — / `AppBarModelSelector` | `ConnectionHint.test.tsx` |
| CustomModelField | `components/molecules/CustomModelField.tsx` | Custom-model-name field with Cancel / "Load model" (Enter loads). | `value`, `onChange`, `onLoad`, `onCancel` | — / `AppBarModelSelector` | `CustomModelField.test.tsx` |
| EnvVarRows | `components/molecules/EnvVarRows.tsx` | Stdio env key/value row editor + "Add variable" + env error + bordered container. | rows value + change/add/remove, `error?` | — / `McpServerForm` | `EnvVarRows.test.tsx` |
| MarkdownRenderer | `components/molecules/MarkdownRenderer.tsx` | Markdown → React (react-markdown) with `ShikiCodeBlock` for code fences. | `content`, streaming caret flag | `ShikiCodeBlock`, `CopyCodeButton` / `MessageBubble` | `MarkdownRenderer.test.tsx` |
| McpConnectionFields | `components/molecules/McpConnectionFields.tsx` | MCP dialog Transport `Select` (`mcp-type-label`) + Name + Command/URL conditional trio (controlled). | `type`, `onTypeChange`, `name`, `onNameChange`, `command`, `onCommandChange`, `url`, `onUrlChange`, `errors` | — / `McpServerForm` | `McpConnectionFields.test.tsx` |
| McpServerRow | `components/molecules/McpServerRow.tsx` | One MCP server row: status dot, name (width-truncated with a full-name tooltip), type badge, crossed-out attachment badge (no files), enable switch, retry (on error), edit, delete, error caption. | `server`, `status`, `onToggleEnabled`, `onRetry`, `onEdit`, `onDelete` | — / `McpServersSection` | `McpServerRow.test.tsx` |
| MessageBubble | `components/molecules/MessageBubble.tsx` | One **persisted** message: role label, timestamp, user text vs assistant `MarkdownRenderer`; system messages (`⏹ Generation stopped`, `⚠ Generation failed`) render as a centered caption. Live streaming belongs to `AssistantTurn`. User messages get two hover actions in the header: **Split** (fork this message onward into a new chat, non-destructive) and **Revert** (behind a confirm dialog — this is destructive and permanent — delete this message onward from THIS session in place and hand its text back to the composer via `chatStore.composerDraft`; the icon is disabled while the session has an active turn). Assistant messages get **Fork** (new chat with everything up to this point). | `message` | `ChatBubble`, `MarkdownRenderer`, `settingsStore`, `sessionStore` (fork/split), `chatStore` (revert) / `MessageList` | `MessageBubble.test.tsx` |
| PendingAttachmentChips | `components/molecules/PendingAttachmentChips.tsx` | Pending-attachment preview row (chips + remove) above the composer. | `files: File[]`, `onRemove(index)` | `AttachmentChip` / `ChatInput` | `PendingAttachmentChips.test.tsx` |
| SessionRow | `components/molecules/SessionRow.tsx` | One session `ListItemButton`: icon, `MarqueeTitle`, `SessionBadges`, per-row `Menu` (owns hover/menu state). | `session`, `isActive`, active/background/pending flags, `onClick`, `onRename`, `onDelete`, `searchSnippet?: string \| null` (plain-text caption under the title when the row is a content-search match), DnD pass-throughs — `isDragSource?`, `dragIndicator?: 'top' \| 'bottom' \| null`, `onDragStartRow`, `onDragOverRow`, `onDropRow`, `onDragEndRow` (all optional; the row is only `draggable` when the drag handlers are passed), `indented?` (pushes the row under a category header), `moveToCategoryOptions?: Array<{ id: string | null; name: string }>` + `onMoveToCategory?` (when provided, inserts a **Move to category** item with a nested submenu — **No category** first), and `data-testid="session-row-<id>"` | `MarqueeTitle`, `SessionBadges` / `Sidebar` | `SessionRow.test.tsx` |
| CategoryHeader | `components/molecules/CategoryHeader.tsx` | One category block header `ListItemButton`: **collapse chevron** (right = collapsed, down = expanded) + bold name + small `Category` icon, and a trailing `...` menu (**Edit** / **Execute filter** (only when `category.autoClassifyActive` AND `embeddingsReady` — hidden, not disabled, when no embeddings backend is usable, same rule as `CategoryDialog`'s Auto-classify switch) / **Delete**) that fades in on hover. Clicking the row toggles the category's fold state (`onToggleCollapse` — the `...` menu stops propagation). An `isSessionDropTarget` outline marks it as a drop zone for dragged sessions. Native HTML5 drag-and-drop pass-throughs (the row is only `draggable` when the drag handlers are passed). | `category: Category`, `collapsed: boolean`, `onToggleCollapse: (category: Category) => void`, `isSessionDropTarget: boolean`, `isDragSource?`, `dragIndicator?: 'top' \| 'bottom' \| null`, `onDragStartCategory`, `onDragOverCategory`, `onDropCategory`, `onDragEndCategory`, `onEdit: (category: Category) => void`, `onDelete: (category: Category) => void`, `onApplyFilterToExisting: (category: Category) => void`, `embeddingsReady: boolean` | `Category` type / `Sidebar` | `CategoryHeader.test.tsx` |
| ToolCallList | `components/molecules/ToolCallList.tsx` | List of `ToolCallChip` for one turn; renders `null` when empty. | `toolCalls: ToolBlock[]` | `ToolCallChip` / `AssistantTurn` | `ToolCallList.test.tsx` |

## Organisms (`components/organisms/`)

| Component | File | Purpose | Key props | Consumes / Consumed-by | Test file |
|---|---|---|---|---|---|
| AddMcpDialog | `components/organisms/AddMcpDialog.tsx` | Thin MCP add/edit `Dialog` wrapper around `McpServerForm`. | `open`, `onClose`, editing server | `McpServerForm` / `McpServersSection` | `AddMcpDialog.test.tsx` |
| AppBarModelSelector | `components/organisms/AppBarModelSelector.tsx` | Model dropdown (`aria-label="Select model"`), refresh, connection state, `ConnectionHint` + `CustomModelField`. | `onSwitchError` | `ConnectionHint`, `CustomModelField`, `settingsStore` / `layouts/AppTopBar` | `AppBarModelSelector.test.tsx` |
| AppearanceSettingsSection | `components/organisms/AppearanceSettingsSection.tsx` | Color-skin select (`THEME_SKINS`). | `themeSkin`, `onThemeSkinChange` | `SettingsSection` / `SettingsPanel` | `AppearanceSettingsSection.test.tsx` |
| AdvancedSettingsSection | `components/organisms/AdvancedSettingsSection.tsx` | "Advanced" settings section: expose attachment paths to the model, and the master switch for the composer's per-message reasoning toggle. | (store-driven) | `SettingsSection`, `settingsStore` / `SettingsPanel` | `AdvancedSettingsSection.test.tsx` |
| ChatWindow | `components/organisms/ChatWindow.tsx` | Chat screen composition: `MessageList` + `StreamingIndicator` + `ChatInput`; wires `chatStore`. Background-response readiness is surfaced only via the sidebar's green dot (`pendingResponses`), not a toast. Errors go to `uiStore.showToast`, not to props. | — (store-driven) | everything below / `App` | `ChatWindow.test.tsx` |
| ConnectionSettingsSection | `components/organisms/ConnectionSettingsSection.tsx` | Connection card: endpoint, API type, API key, "Test connection", last-check alert. | endpoint/key/apiType values + callbacks, `isTesting`, `lastCheck` | `SettingsSection` / `SettingsPanel` | `ConnectionSettingsSection.test.tsx` |
| EmbeddingsSettingsSection | `components/organisms/EmbeddingsSettingsSection.tsx` | "Category auto-classification" card (rendered LAST in `SettingsPanel`), decoupled from the chat connection: a **Local/API** `ToggleButtonGroup` (API disabled with a tooltip when `apiType === 'anthropic'`), then either — Local — a curated-model `Select` (`LOCAL_EMBEDDING_MODELS`) + **Download** button (progress via `onEmbedDownloadProgress`) + a **Delete** button (only shown once downloaded, frees disk space) + a Downloaded/Not-downloaded `Chip`, or — API — a plain manually-typed "Embeddings model" `TextField` (no autocomplete/model list — an advanced field, typed by hand). Calls `db.listLocalEmbeddingModels`/`downloadLocalEmbeddingModel`/`deleteLocalEmbeddingModel` itself (not lifted to `SettingsPanel`); the persisted provider/model-id/text-field values are still controlled from there. | provider/model values + callbacks, `apiType` | `db/client`, `useSettingsStore` (refresh-on-download/delete) / `SettingsPanel` | `EmbeddingsSettingsSection.test.tsx` |
| GenerationSettingsSection | `components/organisms/GenerationSettingsSection.tsx` | Generation card: system prompt, temperature slider, max/context token fields. | prompt/temperature/tokens values + callbacks, `onBlur`, error flags | `SettingsSection` / `SettingsPanel` | `GenerationSettingsSection.test.tsx` |
| McpServerForm | `components/organisms/McpServerForm.tsx` | MCP dialog form body: field state, validation, submit (env block via `EnvVarRows`, **Tool call limit** field — per-server per-turn cap, `0` = unlimited, no upper bound, empty → prefilled default). | `open`, `onClose`, editing server | `McpConnectionFields`, `EnvVarRows`, `mcpStore` / `AddMcpDialog` | `McpServerForm.test.tsx` |
| McpServersSection | `components/organisms/McpServersSection.tsx` | MCP servers section: list of `McpServerRow` + "Add Server" + `AddMcpDialog`. | (store-driven) | `McpServerRow`, `AddMcpDialog`, `mcpStore` / `SettingsPanel` | `McpServersSection.test.tsx` |
| MessageList | `components/organisms/MessageList.tsx` | Scrollable message area: empty state, persisted bubbles, the one live `AssistantTurn`, scroll-to-bottom logic. | `messages`, `turn?`, `activeSessionId` | `MessageBubble`, `AssistantTurn` / `ChatWindow` | `MessageList.test.tsx` |
| ToastHost | `components/organisms/ToastHost.tsx` | The app's single notification surface: renders the single `uiStore.toasts` entry as a `Snackbar`/`Alert` with one dwell time and an optional action button. | — (store-driven) | `uiStore` / `App` | `App.test.tsx`, `stores/uiStore.test.ts` |
| SettingsPanel | `components/organisms/SettingsPanel.tsx` | Settings dialog body: all sections + save/discard; owns settings field state. | — (store-driven) | the three settings sections, `McpServersSection`, `AdvancedSettingsSection`, `settingsStore`, `uiStore` / `App` | `SettingsPanel.test.tsx` |
| Sidebar | `components/organisms/Sidebar.tsx` | Session-list column: New chat, search, list of `SessionRow`, rename/delete dialogs, snackbar. Search is two-stage: a **synchronous** name filter plus a **debounced (300 ms)** `session:search` content search (FTS5 in main) unioned into the list, with the hit snippet passed to `SessionRow` and errors raised via `uiStore.showToast`; a category holding a search match **auto-expands** for the duration of the search (visual only — its persisted `collapsed` flag is untouched). Expanded list is **drag & drop reorderable** (native HTML5 events, no library) **even while searching** — the local `drag` state and all move math read the full unfiltered session/category lists, so a drag behaves identically with or without a query; a drag rewrites the full id list over `session:reorder` and a failure shows the `"Failed to reorder chats"` toast. Header reads **"Chats"** (order is user-defined, not recency) — plus **session categories**: a grouped tree (top-level block first, then one bold `CategoryHeader` per category in user-defined order), an **Add category** button, **per-category collapse** (chevron; persisted via `categor:setCollapsed`, rows render only for expanded categories), category drag-reorder and **cross-category session moves** (both ride one `drag` state with a `kind: 'session' | 'category'` discriminator — a session drag onto a header/into another block re-appends it there over `session:setCategory`, then reorders), **multi-select drag** (dragging a selected row moves all selected ids in display order — search-matching and/or checkbox-selected ids alike), a select-mode **"select all" checkbox** (`select-all-checkbox`, indeterminate when partial) that selects every currently *visible* session — all of them with no query, only the search-matching ones while one is active — create/edit + 3-option delete dialogs, and menu + DnD move-to-category assignment. | — (store-driven) | `SessionRow`, `CategoryHeader`, `useSessions`, `useCategories`, `db/client`, `sessionStore`, `chatStore`, `uiStore` / `App` | `Sidebar.test.tsx` |
| CategoryDialog | `components/organisms/CategoryDialog.tsx` | One shared create/edit `Dialog` ("New Category" / "Edit Category"), seeded via a keyed-remount form body (not a `useEffect` — that trips `react-hooks/set-state-in-effect`). Beyond the name: an optional multiline **description** field (plain free text — no in-dialog explanation of its purpose; with centroids as the primary signal, most categories won't need one) and an **Auto-classify** switch — disabled (with a tooltip) once `MAX_ACTIVE_CLASSIFY_CATEGORIES` other categories already have it active (reads `useCategories()` directly to compute the count; this category's own slot, if editing an already-active one, doesn't count against itself). When NO embeddings backend is usable at all (`isEmbeddingsReady()` from `useSettings.ts` — Local: no model downloaded; API: `apiType === 'anthropic'` or no model typed), the switch is **hidden outright** (`category-dialog-no-embeddings-hint` text instead) rather than shown disabled — a control the user categorically cannot use belongs off the screen. | `open`, `onClose`, `category: Category | null`, `onSubmit: (name: string, content: CategoryContentInput) => void` | `useCategories`, `useSettings` / `Sidebar` | `CategoryDialog.test.tsx` |
| DeleteCategoryDialog | `components/organisms/DeleteCategoryDialog.tsx` | Delete confirmation with two button variants: one button (empty category → **Delete**) or three buttons (with sessions → **Delete category only** / **Delete category and chats**). Button labels are the e2e contract — do not reword. | `open`, `onClose`, `category: Category | null`, `sessionCount: number`, `onConfirm: (mode: 'with-sessions' | 'only') => void` | — / `Sidebar` | `DeleteCategoryDialog.test.tsx` |
| ApplyCategoryFilterDialog | `components/organisms/ApplyCategoryFilterDialog.tsx` | Confirmation for the category menu's **Execute filter** action, shown only when the unassigned count exceeds `CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD` (a smaller count applies directly with no dialog — purely a performance gate). Plain warn-and-confirm; once confirmed, shows a determinate `LinearProgress` with a processed/total count as the bulk-apply runs in batches, and can no longer be dismissed. Only ever touches currently-unassigned sessions. | `open`, `onClose`, `category: Category \| null`, `unassignedCount: number`, `progress: { processed: number; total: number } \| null`, `onConfirm: () => void` | — / `Sidebar` | `ApplyCategoryFilterDialog.test.tsx` |

## Layouts (`components/layouts/`)

| Component | File | Purpose | Key props | Consumes / Consumed-by | Test file |
|---|---|---|---|---|---|
| AppTopBar | `components/layouts/AppTopBar.tsx` | The AppBar + Toolbar: mobile menu button (responsive `sx` display), `AppBarModelSelector`, theme toggle, settings gear. | `onSwitchError` | `AppBarModelSelector`, `uiStore` / `App` | `AppTopBar.test.tsx` |
| ErrorBoundary | `components/layouts/ErrorBoundary.tsx` | Class-based React error boundary; full-screen "Something went wrong" fallback. | `children` | — / `main.tsx` | — (covered by E2E smoke) |

## Templates / Pages

- `components/templates/` — **empty** (no code); role documented in
  `components/templates/README.md`.
- `components/pages/` — **no code**; the app's single page is `src/App.tsx`
  (kept at the root by convention), documented in `components/pages/README.md`.

## `data-testid` / `aria-label` contract

E2E (`packages/gui/e2e/`) and unit tests rely on **stable** `data-testid` /
`aria-label` values. The owning file for each group:

| testid / aria group | Owned by |
|---|---|
| `messages-container` | `organisms/MessageList.tsx` |
| `artifact-list` | `molecules/ArtifactList.tsx` |
| `tool-call-list` | `molecules/ToolCallList.tsx` |
| `toast` | `organisms/ToastHost.tsx` |
| `aria-label="Revert to here"` / `"Split to new chat"` (user messages), `aria-label="Fork from here"` (assistant messages), `confirm-revert` (the Revert confirm dialog's destructive button) | `molecules/MessageBubble.tsx` |
| `mcp-status-dot-${id}`, `mcp-nofiles-badge-${id}`, `mcp-error-caption` | `molecules/McpServerRow.tsx` |
| `mcp-env-error` | `molecules/EnvVarRows.tsx` |
| `tool-call-${callId}`, `tool-call-more-${callId}` | `atoms/ToolCallChip.tsx` |
| `SyncAltIcon` (generating badges) | `atoms/SessionBadges.tsx` |
| `SessionMenuIcon` (per-row menu) | `molecules/SessionRow.tsx` |
| `session-row-${id}` (per-row drag target) | `molecules/SessionRow.tsx` |
| `aria-label="Select model"`, `aria-label="Refresh models"` | `organisms/AppBarModelSelector.tsx` |
| `aria-label="Open chats"`, `aria-label="Settings"`, `aria-label="Switch to white mode"` / `aria-label="Switch to dark mode"` | `layouts/AppTopBar.tsx` |
| `aria-label="New chat"`, search `aria-label="Search chats"` | `organisms/Sidebar.tsx` |
| `aria-label="Attachments: ${name}"`, `aria-label="Retry ${name}"`, `aria-label="Edit ${name}"`, `aria-label="Delete ${name}"`, `aria-label="Enable ${name}"` | `molecules/McpServerRow.tsx` |
| `aria-label="API Endpoint"`, `aria-label="API Key"`, `aria-label="Test connection"`, `aria-label="System Prompt"`, `aria-label="Max Tokens"`, `aria-label="Context Window (tokens)"`, `aria-label="Color skin"` | `organisms/SettingsPanel.tsx` + the three settings-section organisms |
| `category-row-<id>`, `category-menu-<id>`, `category-apply-filter-<id>` | `molecules/CategoryHeader.tsx` |
| `add-category-button` | `organisms/Sidebar.tsx` |
| `select-all-checkbox` (`aria-label="Select all chats"` / `"Select all matching chats"` while searching) | `organisms/Sidebar.tsx` |
| `category-dialog-name`, `category-dialog-description`, `category-dialog-save`, `category-dialog-no-embeddings-hint` (shown instead of the switch when hidden); the Auto-classify switch is queried by `aria-label="Auto-classify"` | `organisms/CategoryDialog.tsx` |
| `delete-category-confirm`, `delete-category-only`, `delete-category-with-sessions` | `organisms/DeleteCategoryDialog.tsx` |
| `apply-filter-dialog-all`, `apply-filter-dialog-limit`, `apply-filter-dialog-limit-input`, `apply-filter-dialog-confirm` | `organisms/ApplyCategoryFilterDialog.tsx` |

Do **not** rename these without updating the specs that query them (unit +
`packages/gui/e2e/`).

## Links

- [Architecture — Renderer (GUI)](../../docs/ARCHITECTURE.md#renderer-gui)
- [Testing](../../docs/TESTING.md)
- [Agent guide](../../AGENTS.md)
