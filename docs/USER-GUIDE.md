# LRD Chat User Guide

## Overview

LRD Chat is a desktop AI chat client that connects to a local AI backend using an OpenAI-compatible or Anthropic-compatible API (selected via the **API type** setting). It supports streaming AI responses, multiple concurrent chat sessions, and background generation with toast notifications.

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
- Attach one or more files via the attachment button — see [Attachments](#attachments) below
- You can send a file on its own, without typing a message
- Previously sent attachments are re-sent with later messages so the model keeps full context

### Revising a Message

- Hover a message you sent to reveal two small icons in its header: **Revert** and **Split**
- **Revert** asks you to confirm, then deletes that message and everything after it from the current chat, then puts its text back in the input field so you can edit and resend it — use this to fix a typo or rephrase a question without leaving a dead-end reply in the transcript
- **Split** instead starts a brand-new chat containing that message onward, leaving the current chat untouched — use this to branch the conversation rather than rewrite it
- Both are disabled while the AI is generating a response in that chat

### Conversation Context

- The AI sees your whole conversation, not just the last message — you can refer back to earlier turns
- In long chats, the oldest messages are dropped first to fit the model's context window; recent messages and the system prompt are always kept

### Streaming Responses

- One answer bubble appears as soon as you send, and everything the turn produces lands inside it
- AI responses stream in real-time, token by token — including after a tool call
- A **Thinking...** indicator shows during the reasoning phase
- A **Generating...** indicator shows during the response phase

When the model uses an MCP tool, the **tool chip** appears in that same bubble, in the
order things happened: the chip while the tool runs, then the answer streaming in below
it. If the model narrates before calling a tool ("Let me check that file…"), that
narration may flash briefly and then disappear — it is the model's aside, not part of
the answer, so it is not kept.

### When Generation Fails

- The failure is reported as a **toast** at the bottom of the window, with the reason
  (for example `AI server is not running. Start the backend on port 8000.`)
- If nothing had been generated yet, the empty answer bubble **disappears** — no red
  bubble is left behind
- If part of the answer had already streamed in, that part is kept
- The chat history gets one short line, `⚠ Generation failed`, so the turn is still
  visible when you scroll back
- A failure in a **background** session names that session in the toast and offers an
  **Open chat** action to jump to it

### Model Shown in Messages

- Each assistant message shows the **specific model** that generated it (e.g. `gpt-4o`) in the message header — not a generic "Assistant" label.
- If the backend does not report a per-request model, the header falls back to the model selected in the top navigation bar.

### Stopping Generation

- Click the **Stop** button during streaming to abort the current generation
- Stop also works while an MCP tool is running — the turn ends there
- Whatever had already streamed in is preserved in the chat history, followed by a
  short `⏹ Generation stopped` line

### Session Switching During Generation

- You can switch to another session while a response is generating
- The original session continues generating in the background
- A spinning icon appears on the generating session in the sidebar
- When complete, a **green dot** appears on that session indicating a pending response

## Sessions

### Creating Sessions

- Click the **+** button in the sidebar to create a new chat
- Sessions appear immediately in the sidebar as "New Chat #N" (numbered) — sending the first message in a brand-new chat (with no session selected yet) names it the same way, so the name is consistent no matter how the chat started

### Renaming Sessions

- **Inline editing:** Click on a session name in the sidebar to edit it directly
- **Dialog edit:** Click the pencil icon next to a session name to open a rename dialog
- AI-generated titles can be accepted or modified
- Renaming a session no longer moves it to the top of the list — order is now user-defined (drag), not recency

### Reordering Sessions

- Saved sessions in the sidebar are reordered by **dragging a row** to a new position — the list is now user-defined, not based on recency, so the header reads **"Chats"** (not "Recent").
- A **new** session always appears on top; you can later drag it down.
- Dragging is disabled while **searching**. In **select** mode rows stay draggable — dragging one selected row moves **all** selected chats together (in list order).
- If a reorder fails, the toast **"Failed to reorder chats"** appears and the order is left unchanged.

### Categorising Sessions

Sessions can be organised into named **categories**, shown in the sidebar as a bold header with the sessions under it.

- **Grouping:** the top-level block (sessions with no category) always comes first, then each category in the order you arrange them. Inside a category, sessions keep the order you drag them into.
- **Collapse / expand:** click the **chevron** left of a category name (or click the header row) to hide its chats; click again to bring them back. The choice is remembered for every category across restarts.
- **Add a category:** click the **Category** icon next to the "Chats" header (the "Add category" button). An empty category stays visible.
- **Rename / edit:** use the `...` menu on a category header → **Edit**.
- **Reorder categories:** drag a category header to a new position (disabled while searching).
- **Move a session between categories:** drag a session row into another category's block (or onto its header) — it lands at the end of that category. Drag rows within a category to reorder them.
- **Move several at once:** in **select** mode, tick the chats you want, then drag one of them — all the selected ones move together (to a category, or out to the top level).
- **Layout:** category headers line up with the top-level chats; the chats inside a category are indented under their header.
- **Pin a chat:** `...` menu → **Pin**. A pinned chat leaves its category and sits at the very top of the list (above all categories); drag pinned chats to reorder them among themselves, **Unpin** returns it to the regular list. Moving a pinned chat into a category unpins it.
- **Assign a session:** the `...` menu on a session row → **Move to category** → pick one (or **No category** to return it to the top level). A session belongs to exactly one category; choosing a new one replaces the previous.
- **Delete a category:** the `...` menu on a header → **Delete**. An empty category asks for confirmation. A category that holds sessions offers three options: delete **only the category** (its sessions return to the top level) or delete the **category and its chats**, or **Cancel**.

### Deleting Sessions

- **Single:** open the **⋮** menu on a session row and click **Delete** — the session is deleted immediately, with no confirmation dialog
- **Batch:** click the **select** icon in the session list header, tick the sessions to remove, then click the **trash** icon — a confirmation dialog shows the count; **Cancel** keeps them, **Delete** removes all of them
- Deleting the active session clears the chat window

### Collapsing & Resizing the Session List

- Click the **collapse** icon in the session list header to shrink the column to a 48 px icon strip (one icon per session, name in a tooltip on hover); the **expand** icon in the strip restores the full list
- On desktop, drag the right edge of the column to make it narrower or wider (200–420 px); the width is remembered across restarts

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

The Settings dialog is organized into bordered **section cards**: **MCP Servers** (top), **Attachments**, **Connection** (API endpoint, API type, API key — a secret, or tick **Expression** for `${env:NAME}` / `${file:/path}` read at every use — response timeout, Test connection), **Generation** (system prompt, temperature, max tokens, context window), and **Appearance** (color skin). Each field carries its own label inside its card.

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
| Response timeout | Seconds to wait for the model to start answering before the turn fails with a timeout error. Local models read the whole conversation first, which can take minutes on long chats | 300 |
| Context Window | How many tokens your model can hold. Backends do not report this, so set it to match your model — leaving it at the default wastes most of a large-context model's capacity | 8192 |

### Attachments

One switch, **Tell the model where files are** (on by default). Everything else happens automatically.

Turning it on lets you say things like *"run this script"* or *"convert this to PDF"* — the model is told where the file sits on your disk so it can hand that path to one of your MCP tools. Note that the path, including your home directory, is sent to whichever backend you configured. Turn it off and files are still read and summarised; only the path stays private.

### Test Connection

- Click **Test connection** to check whether the backend is reachable before relying on it
- A success notice confirms connectivity
- A failure notice explains the problem (unreachable, authentication required, not compatible, invalid URL)

### Saving and Resetting

- Settings are **saved automatically** when you leave a field (blur) — there is **no Save button**. Changes are applied immediately.
- If the **API Endpoint** or **Max Tokens** value is invalid, the field shows a **red border** and is **not saved** until the value is valid (all-or-nothing).
- **Reset** restores all defaults (and clears any red-border validation state).
- Changing the endpoint (and leaving the field) aborts any in-progress generation and clears the chat — this is the endpoint-switch reset

## Attachments

### What the model receives

| You attach | What happens |
|---|---|
| An image | Sent as an image (your model needs vision support to actually see it) |
| A text file (txt, md, csv, json, source code, …) | Its contents go into the message |
| A PDF, DOCX, XLSX, scan… | If a connected MCP server can read it, its text is extracted **before** the message is sent |
| Anything else | The model is told the file's name, type, size and — if enabled — where it is on disk |

Nothing is ever dropped silently. If the content could not be read, the model says so plainly instead of pretending no file arrived.

### Reading documents with an MCP server

Add a server whose tools take a file path — [Apache Tika](https://tika.apache.org/) covers PDF, DOCX, XLSX, PPTX and about a thousand other formats; an OCR server covers scans and photos. Connect it in Settings → **MCP Servers** and that is the whole setup.

Which tool handles which file type is worked out automatically from what each server advertises. There is no mapping table to fill in. When a document is processed you see a tool chip in the conversation, the same one you get for any other MCP call, so it is always visible which server read your file.

If a server should not touch your files — a web-search server, say, whose tools take a URL rather than a document — switch off its **attachments** toggle in the MCP Servers list. The server stays connected and its tools stay available to the model; it simply takes no part in reading attachments.

### When nothing can read the file

The model will tell you it does not have the file's contents. That is the honest answer, and you can act on it: reply *"use Tika on it"*, or just *"use the tools you have"*, and it will call the right tool with the file's path. The file's name and location stay in the conversation, so a follow-up a few turns later still works.

### Files the model creates

Ask for a conversion — *"convert this docx to PDF"* — and the file a tool produces appears as a chip under the answer with two actions:

- **Save as…** — copy it wherever you like. The original is left exactly where the tool wrote it; nothing is moved or deleted.
- **Attach** — put it in the message box as an attachment for your next question.

### Large files

Very long files are shortened before being sent, with a visible `…[truncated N of M chars]` marker, so a single big attachment cannot crowd out your actual question. The complete file stays on disk, so a tool can still work through all of it — useful for a large log you want counted or searched rather than read.

If you routinely attach big documents, raise **Context Window** in Settings → **Generation** to match your model.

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
| **http(s) API key** | A per-server API key, sent as `Authorization: Bearer <key>` on every request | a hidden password field, or tick **Expression** and enter `${env:NAME}` / `${file:/path}` |
| **Tool call limit** | How many tool calls this server may run per chat turn — `0` = unlimited, default `8`, no maximum | `0` |

Click **Add**. The server connects in the background; its status dot updates to green (connected) or red (error). Enabled servers **auto-connect on startup**.

The **Tool call limit** field caps how many times this server's tools may be called during a single chat turn — one message plus the tool round-trips it triggers. `0` means unlimited; the default is `8`; there is no upper bound, so you can raise it to fit a long-running server. When a server hits its limit, its remaining calls in that turn are not executed: they show up as **error chips** carrying the limit message, and the model sees the message too, so it can still finish the turn with a normal answer. Existing servers keep the default `8` — the behaviour the app always had.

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

### Attachment access

The Add/Edit server dialog has a **Use for attachments** switch, on by default. It decides whether this server's tools may be used to **read files you attach**.

Turn it off for a server whose tools are not about documents — a web-search server, for instance. It stays connected and fully available to the model; it simply stops being considered when a document needs reading. A server with it switched off is marked with a **crossed-out attachment icon** in the server list (hover for the reason). See [Attachments](#attachments).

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
