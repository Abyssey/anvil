import { del, enc, fetchJson, postJson, sendJson } from "@/shared/http";
import type { Project, ProjectMemory } from "./projectTypes";

export const projectsApi = {
  listProjects: (): Promise<Project[]> => fetchJson("/api/projects"),
  createProject: (path: string): Promise<Project> => postJson("/api/projects", { path }),
  updateProject: (
    projectId: string,
    patch: { name?: string; is_pinned?: boolean },
  ): Promise<Project> => sendJson("PATCH", `/api/projects/${enc(projectId)}`, patch),
  deleteProject: (projectId: string, options?: { deleteWorkspace?: boolean }): Promise<void> =>
    del(
      `/api/projects/${enc(projectId)}${options?.deleteWorkspace ? "?delete_workspace=true" : ""}`,
    ),
  getProjectMemory: (projectId: string, signal?: AbortSignal): Promise<ProjectMemory> =>
    fetchJson(`/api/projects/${enc(projectId)}/memory`, { signal }),
  updateProjectMemory: (projectId: string, content: string): Promise<ProjectMemory> =>
    sendJson("PUT", `/api/projects/${enc(projectId)}/memory`, { content }),
  clearProjectMemory: (projectId: string): Promise<void> =>
    del(`/api/projects/${enc(projectId)}/memory`),
};
