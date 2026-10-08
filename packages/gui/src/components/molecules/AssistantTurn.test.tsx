import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import AssistantTurn from './AssistantTurn';
import { createTurn, withPreparedTools, type TurnState } from '../../utils/turnReducer';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { SettingsSnapshot } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';

const settingsSnapshot = (overrides: Partial<SettingsSnapshot> = {}): SettingsSnapshot => ({
  apiEndpoint: DEFAULT_API_ENDPOINT,
  systemPrompt: '',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai',
  localEmbeddingsModelReady: false,
  ...overrides,
});

const turnWith = (overrides: Partial<TurnState>): TurnState => ({
  ...createTurn('s1', 't1', 'streaming', 0),
  ...overrides,
});

describe('AssistantTurn', () => {
  beforeEach(() => {
    setEventsChannel({ getSettings: vi.fn().mockResolvedValue(settingsSnapshot({ selectedModel: 'local-model' })) });
  });

  it('streams the answer text with a cursor while the turn is open', async () => {
    await renderSettled(<AssistantTurn turn={turnWith({ blocks: [{ kind: 'text', round: 0, text: 'Hello' }] })} />);
    expect(screen.getByText(/Hello/)).toBeInTheDocument();
    expect(screen.getByText(/▊/)).toBeInTheDocument();
  });

  it('drops the cursor once the turn has settled', async () => {
    await renderSettled(
      <AssistantTurn turn={turnWith({ status: 'done', blocks: [{ kind: 'text', round: 0, text: 'Hello' }] })} />,
    );
    expect(screen.queryByText(/▊/)).not.toBeInTheDocument();
  });

  it('shows the MCP tool chips inside the same bubble as the answer', async () => {
    const turn = withPreparedTools(turnWith({ blocks: [{ kind: 'text', round: 1, text: 'The answer.' }] }), [
      { callId: 'c1', toolName: 'tika__extract', serverName: 'Tika', status: 'done', result: 'text' },
    ]);
    await renderSettled(<AssistantTurn turn={turn} />);
    // The server chip renders first; its call only shows once clicked.
    const serverChip = screen.getByTestId('server-tool-chip-Tika');
    expect(serverChip).toHaveTextContent('Tika · 1');
    fireEvent.click(serverChip);
    expect(screen.getByTestId('tool-call-c1')).toHaveTextContent('tika__extract');
    expect(screen.getByText(/The answer\./)).toBeInTheDocument();
  });

  it('lists files the tools produced', async () => {
    await renderSettled(
      <AssistantTurn
        turn={turnWith({
          artifacts: [{ sessionId: 's1', filename: 'out.pdf', mimeType: 'application/pdf', size: 2048, path: '/tmp/out.pdf' }],
        })}
      />,
    );
    expect(screen.getByText('out.pdf')).toBeInTheDocument();
  });

  it('labels the bubble with the model the backend served', async () => {
    await renderSettled(<AssistantTurn turn={turnWith({ model: 'served-model' })} />);
    expect(screen.getByText('served-model')).toBeInTheDocument();
  });
});
