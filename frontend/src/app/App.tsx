import { lazy, Suspense, useEffect } from "react";
import { AppErrorBoundary } from "@/shared/ui";
import {
  LazyAddProjectDialog,
  useProjectsStore,
  useWorkspaceStore,
} from "@/features/workspace";
import { useSessionsStore } from "@/features/sessions";
import {
  addProject,
  bootstrapWorkbench,
  selectProject,
} from "@/app/orchestration/workbenchActions";
import { WorkspaceShell } from "@/app/shell/WorkspaceShell";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";

const LazyWorkbenchSettingsDialog = lazy(() =>
  import("@/app/shell/WorkbenchSettingsDialog").then((m) => ({
    default: m.WorkbenchSettingsDialog,
  })),
);

const LazyWorkbenchCommandPalette = lazy(() =>
  import("@/app/shell/WorkbenchCommandPalette").then((m) => ({
    default: m.WorkbenchCommandPalette,
  })),
);

export function App() {
  const settingsTab = useWorkbenchUiStore((s) => s.settingsTab);
  const setSettingsTab = useWorkbenchUiStore((s) => s.setSettingsTab);
  const closeSettings = useWorkbenchUiStore((s) => s.closeSettings);
  const addProjectOpen = useWorkbenchUiStore((s) => s.addProjectOpen);
  const closeAddProject = useWorkbenchUiStore((s) => s.closeAddProject);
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
        {settingsTab !== null && (
          <LazyWorkbenchSettingsDialog
            activeTab={settingsTab}
            workspacePath={workspacePath}
            workspaceName={workspaceInfo?.name}
            projectId={activeProjectId}
            onSelectTab={setSettingsTab}
            onClose={closeSettings}
            onLlmSaved={() => setStreamError(null)}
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
