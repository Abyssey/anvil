import { buildQuery, del, enc, fetchJson, postJson, sendJson } from "@/shared/http";
import type {
  McpScope,
  McpServerConfig,
  McpServerUpsertRequest,
  McpStateResponse,
  McpTestRequest,
  McpTestResult,
} from "./mcpTypes";

export const mcpApi = {
  listServers: (workspacePath?: string, projectId?: string): Promise<McpServerConfig[]> =>
    fetchJson(
      `/api/agent/mcp/servers${buildQuery({
        workspace_path: workspacePath || undefined,
        project_id: projectId || undefined,
      })}`,
    ),
  upsertServer: (req: McpServerUpsertRequest): Promise<McpServerConfig> =>
    sendJson("PUT", "/api/agent/mcp/servers", req),
  deleteServer: (scope: McpScope, name: string, workspacePath?: string): Promise<void> =>
    del(
      `/api/agent/mcp/servers/${enc(scope)}/${enc(name)}${buildQuery({
        workspace_path: workspacePath || undefined,
      })}`,
    ),
  setServerEnabled: (
    projectId: string,
    name: string,
    enabled: boolean,
  ): Promise<McpStateResponse> =>
    sendJson("PATCH", "/api/agent/mcp/state", {
      project_id: projectId,
      name,
      enabled,
    }),
  testServer: (req: McpTestRequest): Promise<McpTestResult> =>
    postJson("/api/agent/mcp/test", req),
};
