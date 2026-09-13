#!/usr/bin/env node
/**
 * MCP echo server (stdio transport) — E2E fixture.
 *
 * Exposes exactly one tool: `echo` — returns the `input` string as a text
 * result. Uses the low-level `Server` class (no zod dependency) so the
 * fixture resolves cleanly from the gui package.
 *
 * Run manually: `node packages/gui/e2e/fixtures/mcp-echo-server.mjs`
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server(
  { name: 'mcp-echo-fixture', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'echo',
      description: 'Echo the input string back as the result',
      inputSchema: {
        type: 'object',
        properties: { input: { type: 'string', description: 'Text to echo back' } },
        required: ['input'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const params = request.params || {};
  const args = params.arguments || {};
  const input = args.input;
  return { content: [{ type: 'text', text: typeof input === 'string' ? input : String(input == null ? '' : input) }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
