# Agent: GUI — Yet Another AI Chat

## Rola
Zbudować interfejs GUI używając React + MUI (Material UI).

## Zadania

1. **App entry** (`packages/gui/src/App.tsx`)
   - MUI ThemeProvider z custom theme
   - Layout: Sidebar (left) + ChatArea (center)
   - Zustand stores integration

2. **MUI Components**
   - `packages/gui/src/components/Sidebar.tsx` — lista sesji, przycisk new chat, rename, delete
   - `packages/gui/src/components/ChatWindow.tsx` — obszar wiadomości, scroll, auto-scroll
   - `packages/gui/src/components/MessageBubble.tsx` — user/assistant messages, markdown rendering
   - `packages/gui/src/components/ChatInput.tsx` — textarea, send button, file upload
   - `packages/gui/src/components/StreamingIndicator.tsx` — "Myśli..." + streaming text
   - `packages/gui/src/components/SettingsPanel.tsx` — API endpoint, system prompt, temperature
   - `packages/gui/src/components/ModelSelector.tsx` — dropdown z modeli z LM Studio

3. **MUI Theme** (`packages/gui/src/theme.ts`)
   - Custom theme z kolorami MUI
   - Dark mode support
   - Typography: Roboto (standard MUI)
   - Spacing: 8px grid

4. **MUI Components do użycia**
   - `Drawer` — sidebar
   - `Box`, `Stack`, `Grid` — layout
   - `Button`, `TextField`, `TextareaAutosize` — inputs
   - `IconButton`, `Menu`, `MenuItem` — actions
   - `Snackbar`, `Alert` — notifications
   - `Dialog` — confirmations
   - `Paper` — chat bubbles container
   - `LinearProgress` — loading states
   - `Chip` — model badges
   - `Autocomplete` — model selector

## Zasady

- Arrow functions everywhere
- MUI components tylko (nie custom CSS tam gdzie MUI wystarcza)
- Props typing z MUI types
- Responsive layout (mobile-friendly)
- Dark mode jako default

## Output

Po wykonaniu:
- `tsc --noEmit` przechodzi
- `pnpm test` — komponenty testowane z mock stores
- GUI renderuje się bez błędów w dev mode
