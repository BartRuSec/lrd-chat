export interface MessageRow {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  created_at: number;
  tool_calls: string | null;
}

export interface AttachmentMetaRow {
  id: string;
  messageId: string;
  filename: string;
  mimeType: string;
  size: number;
  extractedBy: string | null;
}
