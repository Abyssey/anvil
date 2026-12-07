import { lazy, Suspense, useEffect } from "react";
import { AppErrorBoundary } from "@/shared/ui";
import { LazyMcpDialog, LazySettingsDialog } from "@/features/agent";
import {
  LazyAddProjectDialog,
  LazyProjectMemoryDialog,
  useProjectsStore,
  useWorkspaceStore,
} from "@/features/workspace";
import { useSessionsStore } from "@/features/sessions";
import { LazySkillsDialog } from "@/features/skills";
import {
  addProject,
  bootstrapWorkbench,
  selectProject,
} from "@/app/orchestration/workbenchActions";
import { WorkspaceShell } from "@/app/shell/WorkspaceShell";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";

const LazyWorkbenchCommandPalette = lazy(() =>
  import("@/app/shell/WorkbenchCommandPalette").then((m) => ({
    default: m.WorkbenchCommandPalette,
  })),
);

export function App() {
  const settingsOpen = useWorkbenchUiStore((s) => s.settingsOpen);
  const closeSettings = useWorkbenchUiStore((s) => s.closeSettings);
  const addProjectOpen = useWorkbenchUiStore((s) => s.addProjectOpen);
  const closeAddProject = useWorkbenchUiStore((s) => s.closeAddProject);
  const skillsOpen = useWorkbenchUiStore((s) => s.skillsOpen);
  const closeSkills = useWorkbenchUiStore((s) => s.closeSkills);
  const mcpOpen = useWorkbenchUiStore((s) => s.mcpOpen);
  const closeMcp = useWorkbenchUiStore((s) => s.closeMcp);
  const memoryOpen = useWorkbenchUiStore((s) => s.memoryOpen);
  const closeMemory = useWorkbenchUiStore((s) => s.closeMemory);
  const commandPaletteOpen = useWorkbenchUiStore((s) => s.commandPaletteOpen);
  const closeCommandPalette = useWorkbenchUiStore((s) => s.closeCommandPalette);

  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const workspaceInfo = useWorkspaceStore((s) => s.workspaceInfo);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const setStreamError = useSessionsStore((s) => s.setStreamError);

  useEffect(() => {
    let active = true;
    void bootstrapWorkbench(() => active);
    return () => {
      active = false;
    };
  }, []);

  return (
    <AppErrorBoundary>
      <WorkspaceShell />
      <Suspense fallback={null}>
        {settingsOpen && (
          <LazySettingsDialog
            isOpen={settingsOpen}
            onClose={closeSettings}
            onSaved={() => setStreamError(null)}
          />
        )}
        {addProjectOpen && (
          <LazyAddProjectDialog
            isOpen={addProjectOpen}
            workspacePath={workspacePath}
            onClose={closeAddProject}
            onSelectProject={selectProject}
            onAddProject={addProject}
          />
        )}
        {skillsOpen && (
          <LazySkillsDialog
            isOpen={skillsOpen}
            workspacePath={workspacePath}
            projectId={activeProjectId}
            onClose={closeSkills}
          />
        )}
        {mcpOpen && (
          <LazyMcpDialog
            isOpen={mcpOpen}
            workspacePath={workspacePath}
            projectId={activeProjectId}
            onClose={closeMcp}
          />
        )}
        {memoryOpen && (
          <LazyProjectMemoryDialog
            isOpen={memoryOpen}
            workspacePath={workspacePath}
            workspaceName={workspaceInfo?.name}
            onClose={closeMemory}
          />
        )}
        {commandPaletteOpen && (
          <LazyWorkbenchCommandPalette
            isOpen={commandPaletteOpen}
            onOpenChange={(open) => {
              if (!open) closeCommandPalette();
            }}
          />
        )}
      </Suspense>
    </AppErrorBoundary>
  );
}
