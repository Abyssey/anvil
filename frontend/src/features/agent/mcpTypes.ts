export type McpTransport = "stdio" | "http" | "sse";
export type McpScope = "global" | "project";

export interface McpServerConfig {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string | null;
  args: string[];
  env: Record<string, string>;
  cwd?: string | null;
  url?: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  description: string;
  secret_keys: string[];
}

export interface McpServerUpsertRequest {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  url?: string | null;
  headers?: Record<string, string>;
  enabled?: boolean;
  description?: string;
  workspace_path?: string | null;
  project_id?: string | null;
}

export interface McpTestRequest {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  url?: string | null;
  headers?: Record<string, string>;
  workspace_path?: string | null;
}

export interface McpToolInfo {
  name: string;
  qualified_name: string;
  description: string;
  read_only: boolean;
  destructive: boolean;
}

export interface McpTestResult {
  ok: boolean;
  server_name: string;
  tool_count: number;
  tools: McpToolInfo[];
  error?: string | null;
}

export interface McpStateResponse {
  project_id: string;
  disabled_servers: string[];
}
