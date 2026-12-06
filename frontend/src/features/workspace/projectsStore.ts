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

export const useProjectsStore = create<ProjectsStoreState>((set) => ({
  ...INITIAL_STATE,
  setProjects: (projects) => set({ projects }),
  setActiveProjectId: (activeProjectId) => set({ activeProjectId }),
  upsertProject: (project) =>
    set((s) => ({
      projects: s.projects.some((p) => p.id === project.id)
        ? s.projects.map((p) => (p.id === project.id ? project : p))
        : [...s.projects, project],
    })),
  refreshProjects: async () => {
    const projects = await projectsApi.listProjects();
    set({ projects });
    return projects;
  },
  reset: () => set({ projects: [], activeProjectId: null }),
}));
