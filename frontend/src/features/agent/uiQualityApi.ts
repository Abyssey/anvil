import { buildQuery, fetchJson, sendJson } from "@/shared/http";
import type { UiQualityState, UiQualityUpdateRequest } from "./uiQualityTypes";

export const uiQualityApi = {
  getState: (projectId?: string, workspacePath?: string): Promise<UiQualityState> =>
    fetchJson(
      `/api/agent/ui-quality/state${buildQuery({
        project_id: projectId || undefined,
        workspace_path: workspacePath || undefined,
      })}`,
    ),
  updateState: (req: UiQualityUpdateRequest): Promise<UiQualityState> =>
    sendJson("PATCH", "/api/agent/ui-quality/state", req),
};
