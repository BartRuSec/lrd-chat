export interface McpServerRow {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  enabled: number;
  config_json: string;
  created_at: number;
  updated_at: number;
}
