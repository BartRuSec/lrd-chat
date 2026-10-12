import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { render, cleanup, act, screen } from '@testing-library/react';
import { useChat, useActiveTurn } from './useChat';
import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';
import { createTurn } from '@lrd-chat/shared/turn';
import type { StreamEnvelope } from '@lrd-chat/shared/stream';

/** Reads only the stable derived booleans + actions — the composer's slice. */
const ComposerProbe = () => {
  const { isStreaming, isThinking, isPreparing } = useChat();
  return <span data-testid="composer">{`${isStreaming}-${isThinking}-${isPreparing}`}</span>;
};

/** Reads the volatile turn — the answer area's slice. */
const AnswerProbe = () => {
  const turn = useActiveTurn();
  return <span data-testid="answer">{turn ? turn.blocks.length : -1}</span>;
};

describe('useChat / useActiveTurn re-render behaviour (F1.2)', () => {
  beforeEach(() => {
    cleanup();
    useSessionStore.setState({ activeSessionId: 's1' });
    useChatStore.setState({
      turns: new Map([['s1', createTurn('s1', 't1', 'streaming', 0)]]),
      pendingResponses: new Map(),
    });
  });

  const fireDelta = (text: string) =>
    act(() => {
      useChatStore
        .getState()
        .applyStreamEvent({ sessionId: 's1', turnId: 't1', round: 0, event: { type: 'text-delta', text } } as StreamEnvelope);
    });

  it('the composer (useChat) does NOT re-render on text deltas', () => {
    let renders = 0;
    render(
      <React.Profiler id="composer" onRender={() => { renders += 1; }}>
        <ComposerProbe />
      </React.Profiler>,
    );
    const afterMount = renders;
    expect(afterMount).toBe(1);

    for (let i = 0; i < 25; i++) fireDelta('x');

    // 25 tokens, one store update each — the composer never re-rendered.
    expect(renders).toBe(afterMount);
    expect(screen.getByTestId('composer')).toHaveTextContent('true-false-false');
  });

  it('the answer (useActiveTurn) DOES re-render on text deltas', () => {
    let renders = 0;
    render(
      <React.Profiler id="answer" onRender={() => { renders += 1; }}>
        <AnswerProbe />
      </React.Profiler>,
    );
    const afterMount = renders;
    expect(afterMount).toBe(1);

    for (let i = 0; i < 5; i++) fireDelta('x');

    expect(renders).toBeGreaterThan(afterMount);
  });
});