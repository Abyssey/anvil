import { create } from "zustand";
import { projectsApi } from "./projectsApi";
import type { Project } from "./projectTypes";

export interface ProjectsStoreState {
  projects: Project[];
  activeProjectId: string | null;
  setProjects: (projects: Project[]) => void;
  setActiveProjectId: (projectId: string | null) => void;
  upsertProject: (project: Project) => void;
  refreshProjects: () => Promise<Project[]>;
  reset: () => void;
}

const INITIAL_STATE = {
  projects: [] as Project[],
  activeProjectId: null as string | null,
};

const sortProjects = (items: Project[]): Project[] =>
  [...items].sort((a, b) => {
    const pinDiff = Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned));
    if (pinDiff !== 0) return pinDiff;
    const tb = Date.parse(b.updated_at);
    const ta = Date.parse(a.updated_at);
    return Number.isFinite(tb) && Number.isFinite(ta) ? tb - ta : 0;
  });

export const useProjectsStore = create<ProjectsStoreState>((set) => ({
  ...INITIAL_STATE,
  setProjects: (projects) => set({ projects: sortProjects(projects) }),
  setActiveProjectId: (activeProjectId) => set({ activeProjectId }),
  upsertProject: (project) =>
    set((s) => ({
      projects: sortProjects(
        s.projects.some((p) => p.id === project.id)
          ? s.projects.map((p) => (p.id === project.id ? project : p))
          : [...s.projects, project],
      ),
    })),
  refreshProjects: async () => {
    const projects = sortProjects(await projectsApi.listProjects());
    set({ projects });
    return projects;
  },
  reset: () => set({ projects: [], activeProjectId: null }),
}));
