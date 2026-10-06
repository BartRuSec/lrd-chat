import React from 'react';
import ChatBubble from '../atoms/ChatBubble';
import MarkdownRenderer from './MarkdownRenderer';
import ToolCallList from './ToolCallList';
import ArtifactList from './ArtifactList';
import { useBackendSettings } from '../../hooks/useBackendSettings';
import { answerText, toolBlocks, type TurnState } from '../../utils/turnReducer';

interface AssistantTurnProps {
  turn: TurnState;
}

/**
 * The live answer bubble — ONE container, open from the moment the user hits
 * send until the turn settles.
 *
 * Everything the turn produced lives inside it: the MCP tool chips (which
 * used to hang below the whole message list, detached from the answer they
 * belong to), any files those tools produced, and the answer text streaming
 * in. Tool chips come first because that is the order they happen in — a
 * tool-calling round always precedes the round that answers.
 *
 * Text from a round that turned out to be a tool-calling round is already
 * gone: `turnReducer` retracts it when the tool call lands, so what remains
 * here is the answer itself.
 */
const AssistantTurn: React.FC<AssistantTurnProps> = ({ turn }) => {
  const selectedModel = useBackendSettings().settings?.selectedModel ?? '';
  const tools = toolBlocks(turn);
  const text = answerText(turn);
  const isStreaming = turn.status === 'streaming' || turn.status === 'thinking' || turn.status === 'preparing';

  return (
    <ChatBubble variant="assistant" label={turn.model || selectedModel || 'Assistant'}>
      {tools.length > 0 && <ToolCallList toolCalls={tools} />}
      {turn.artifacts.length > 0 && <ArtifactList artifacts={turn.artifacts} />}
      <MarkdownRenderer content={text + (isStreaming ? '▊' : '')} streaming={isStreaming} />
    </ChatBubble>
  );
};

export default AssistantTurn;
