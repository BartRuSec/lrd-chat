# LRD Chat User Guide

## Overview

LRD Chat is a desktop AI chat client that connects to a local AI backend using an OpenAI-compatible or Anthropic-compatible API (selected via the **API type** setting; e.g. the MTPLX proxy). It supports streaming AI responses, multiple concurrent chat sessions, and background generation with toast notifications.

## Quick Start

1. Install dependencies: `pnpm install`
2. Make sure your AI backend is running (default: an OpenAI-compatible endpoint at `http://localhost:8000/v1`)
3. Run `pnpm dev` to start LRD Chat
4. If the model selector shows "Not connected to the AI backend", open Settings (gear icon in the top bar) and set a reachable endpoint
5. Send a message to begin chatting

## Chat

### Sending Messages

- Type a message in the input field at the bottom of the chat window
- Press Enter or click the Send button to submit
- Attach one or more files via the attachment button — they are sent to the model along with your message
- Attached **images** are shown to the model (a vision-capable model is required to actually "see" them)
- Attached **text files** (txt, md, json, xml, yaml, …) are embedded in the message as text
- Other file types are kept with the message but are not sent to the model
- Previously sent attachments are re-sent with later messages so the model keeps full context

### Conversation Context

- The AI sees your whole conversation, not just the last message — you can refer back to earlier turns
- In long chats, the oldest messages are dropped first to fit the model's context window; recent messages and the system prompt are always kept

### Streaming Responses

- AI responses stream in real-time as you type
- A **Thinking...** indicator shows during the reasoning phase
- A **Generating...** indicator shows during the response phase

### Model Shown in Messages

- Each assistant message shows the **specific model** that generated it (e.g. `gpt-4o`) in the message header — not a generic "Assistant" label.
- If the backend does not report a per-request model, the header falls back to the model selected in the top navigation bar.

### Stopping Generation

- Click the **Stop** button during streaming to abort the current generation
- The partial response is preserved in the chat history

### Session Switching During Generation

- You can switch to another session while a response is generating
- The original session continues generating in the background
- A spinning icon appears on the generating session in the sidebar
- When complete, a **green dot** appears on that session indicating a pending response

## Sessions

### Creating Sessions

- Click the **+** button in the sidebar to create a new chat
- Sessions appear immediately in the sidebar as "New Chat"

### Renaming Sessions

- **Inline editing:** Click on a session name in the sidebar to edit it directly
- **Dialog edit:** Click the pencil icon next to a session name to open a rename dialog
- AI-generated titles can be accepted or modified

### Deleting Sessions

- Click the trash icon next to a session name
- A confirmation dialog appears before deletion
- Deleting the active session clears the chat window

### Session Indicators

| Indicator | Meaning |
|-----------|---------|
| Spinning SyncAltIcon (gray) | Session is currently generating (active) |
| Spinning SyncAltIcon (blue) | Session is generating in background |
| Green dot | Background response is ready to view |

## Background Generation

When you switch sessions during AI generation:

1. The original session continues generating in the background
2. A **Generating in background...** indicator appears at the bottom of the chat window
3. When complete, a **Background response ready** bar appears
4. Click the bar or the green dot on the session to view the response
5. The response is automatically saved to the correct session

## Settings

### Accessing Settings

Click the **gear icon** (⚙) in the top navigation bar — next to the model selector — to open the Settings dialog. Close it with the **X** button, the **Escape** key, or by clicking outside.

The Settings dialog is organized into bordered **section cards**: **MCP Servers** (top), **Connection** (API endpoint, API type, API key, Test connection), **Generation** (system prompt, temperature, max tokens), and **Appearance** (color skin). Each field carries its own label inside its card.

### Configuration Options

| Setting | Description | Default |
|---------|-------------|---------|
| API Endpoint | URL of your AI backend (e.g. `http://localhost:8000/v1`) | `http://localhost:8000/v1` |
| API Type | Request/response format: **OpenAI** (`/v1/chat/completions`) or **Anthropic** (Messages API, `/v1/messages`) | OpenAI |
| API Key / Bearer Token | Authentication token for the backend (sent as `Authorization: Bearer` for OpenAI, `x-api-key` for Anthropic) — stored locally, never shown or logged | (empty) |
| Model | Model to use for generation (from the backend's model list) | (first available) |
| System Prompt | Instructions for the AI | "You are a helpful assistant. Respond in the same language as the user." |
| Temperature | Randomness (0.0–1.0) | 0.7 |
| Max Tokens | Maximum response length | 4096 |

### Test Connection

- Click **Test connection** to check whether the backend is reachable before relying on it
- A success notice confirms connectivity
- A failure notice explains the problem (unreachable, authentication required, not compatible, invalid URL)

### Saving and Resetting

- Settings are **saved automatically** when you leave a field (blur) — there is **no Save button**. Changes are applied immediately.
- If the **API Endpoint** or **Max Tokens** value is invalid, the field shows a **red border** and is **not saved** until the value is valid (all-or-nothing).
- **Reset** restores all defaults (and clears any red-border validation state).
- Changing the endpoint (and leaving the field) aborts any in-progress generation and clears the chat — this is the endpoint-switch reset

## MCP Servers

MCP (Model Context Protocol) servers expose **tools** that the AI can call during a conversation — for example a code-search server, a database server, or a custom integration. Once configured, tools are invoked automatically while a response generates; you see **tool-usage chips** inline in the chat.

### Accessing MCP Servers

Open the Settings dialog (gear icon ⚙ in the top bar). **MCP Servers** appears at the top of the Settings dialog.

What you see for each configured server:

| Control | What it does |
|---------|--------------|
| Status dot | Green = connected, amber = connecting, red = error, grey = not connected. On **error**, the reason is shown inline under the row (and still on hover) |
| Type badge | `stdio` or `http` |
| Toggle switch | Connect (on) / disconnect (off) the server |
| Delete icon | Remove the server from the list |
| Edit icon (✏️) | Open the edit dialog with the server's current config prefilled |
| Retry icon (🔄) | Shown only when the server is in **error** state — reconnects it |
| **Add Server** | Open the add-server dialog |

An empty list shows **"No MCP servers configured"**.

### Adding a Server

Click **Add Server**. Enter a **Name** (required, 1–64 characters) and choose a transport:

| Transport | Field | Example |
|-----------|-------|---------|
| **stdio (command)** | A command line — an executable plus flags | `node /path/to/server.js --flag value` |
| **stdio env vars** | Optional environment variables applied to the spawned process (server values win) | added via **Add variable** |
| **http(s)** | A server URL (and optionally request headers) | `https://mcp.example.com/sse` |
| **http(s) API key** | A per-server API key, sent as `Authorization: Bearer <key>` on every request | a hidden password field |

Click **Add**. The server connects in the background; its status dot updates to green (connected) or red (error). Enabled servers **auto-connect on startup**.

Each configured server shows a small **credential badge** in the list — `env: N` (stdio with env vars) or `API key` (http with a key) — so you can tell at a glance which servers carry per-server credentials. No values are displayed.

### Editing a Server

Click the **Edit** icon (✏️) on a server row to open the edit dialog with its current config prefilled. Change the name, command, transport, or enable/disable state, then click **Save**. The change is persisted and — if the server is enabled — the app disconnects the old connection and reconnects automatically (the status dot goes amber while reconnecting, then green or red).

> To switch a server's transport (`stdio` ↔ `http`) or change its command, edit it in place rather than deleting it — editing preserves the server's identity and reuses the same connection.

### Connection Status & Retry

Each server shows a **status dot** and, when it fails, a friendly reason inline under the row:

| Dot color | Meaning |
|-----------|---------|
| Green | Connected — its tools are available to the model |
| Amber | Connecting (still establishing the connection) |
| Red | Error — the connection failed; the reason is shown inline |
| Grey | Not connected (disabled) |

If a server shows **error**, click the **Retry** icon (🔄) to reconnect it. A common cause is a command that isn't found on the app's `PATH` even though it works in your terminal — follow the friendly "Command not found" message, or edit the server to use the command's **absolute path**.

### Using MCP Tools in Chat

While a response is generating, each tool call appears as a **chip** inline in the chat:

- **Calling** — amber chip with a spinner
- **Done** — green chip; click it to expand/collapse the tool's result text (a "show more" link appears for long results)
- **Error** — red chip; click it to expand/collapse the error message

Tool usage is **transient**: only the final AI response is saved to the chat history, not the individual tool calls.

## Model Selection

The model selector in the top navigation bar is **gated on the backend connection**:

| State | What you see |
|-------|--------------|
| Not connected | Selector is disabled; a **"Not connected to the AI backend"** hint with **Open Settings** and **Retry** buttons |
| Connecting | Selector is disabled with a small spinner |
| Connected | Selector is enabled and lists the models from your backend |

- The app checks the connection **automatically at startup** and **after you save a new endpoint/API key**
- If the backend goes away while you're chatting, the selector returns to the not-connected state after an error — click **Retry** (or fix the endpoint in Settings) to reconnect
- **Open Settings** jumps straight to the Settings dialog so you can fix the endpoint
- The model dropdown inside the Settings dialog is a configuration surface and is available regardless of the connection state

## Closing the Window

- Closing the window (button **X**) **quits the application** on all platforms — LRD Chat has no system tray or background icon.
- On macOS, this overrides the default "hide to Dock" behavior, so quitting fully exits the app.

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| Enter | Send message |
| Escape | Cancel inline editing / close dialogs |
| F3 | Stop generation |
