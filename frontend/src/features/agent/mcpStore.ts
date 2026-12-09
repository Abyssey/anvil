import { create } from "zustand";
import { mcpApi } from "./mcpApi";
import type { McpServerConfig } from "./mcpTypes";

export interface McpStoreState {
  servers: McpServerConfig[];
  isLoading: boolean;
  refreshServers: (workspacePath?: string, projectId?: string) => Promise<void>;
  toggleServerEnabled: (
    projectId: string,
    name: string,
    enabled: boolean,
    workspacePath?: string,
  ) => Promise<void>;
  reset: () => void;
}

export const useMcpStore = create<McpStoreState>((set) => ({
  servers: [],
  isLoading: false,

  refreshServers: async (workspacePath, projectId) => {
    set({ isLoading: true });
    try {
      const servers = await mcpApi.listServers(workspacePath, projectId);
      set({ servers });
    } catch {
      // Errors surfaced directly inside McpSettingsPane when open
    } finally {
      set({ isLoading: false });
    }
  },

  toggleServerEnabled: async (projectId, name, enabled, workspacePath) => {
    await mcpApi.setServerEnabled(projectId, name, enabled);
    const servers = await mcpApi.listServers(workspacePath, projectId);
    set({ servers });
  },

  reset: () => set({ servers: [], isLoading: false }),
}));
