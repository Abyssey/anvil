import { del, enc, fetchJson, postJson, sendJson } from "@/shared/http";
import type { Project, ProjectMemory } from "./types";

export const projectsApi = {
  listProjects: (): Promise<Project[]> => fetchJson("/api/projects"),
  createProject: (path: string): Promise<Project> => postJson("/api/projects", { path }),
  deleteProject: (projectId: string): Promise<void> => del(`/api/projects/${enc(projectId)}`),
  getProjectMemory: (projectId: string): Promise<ProjectMemory> =>
    fetchJson(`/api/projects/${enc(projectId)}/memory`),
  updateProjectMemory: (projectId: string, content: string): Promise<ProjectMemory> =>
    sendJson("PUT", `/api/projects/${enc(projectId)}/memory`, { content }),
  clearProjectMemory: (projectId: string): Promise<void> =>
    del(`/api/projects/${enc(projectId)}/memory`),
};
