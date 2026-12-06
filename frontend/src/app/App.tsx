import { useEffect } from "react";
import { AppErrorBoundary } from "@/shared/ui";
import { SettingsDialog } from "@/features/agent";
import { AddProjectDialog, ProjectMemoryDialog, useProjectsStore } from "@/features/workspace";
import { useSessionsStore } from "@/features/sessions";
import { SkillsDialog } from "@/features/skills";
import { useWorkspaceStore } from "@/features/workspace";
import {
  addProject,
  bootstrapWorkbench,
  selectProject,
} from "@/app/orchestration/workbenchActions";
import { WorkspaceShell } from "@/app/shell/WorkspaceShell";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";

export function App() {
  const settingsOpen = useWorkbenchUiStore((s) => s.settingsOpen);
  const closeSettings = useWorkbenchUiStore((s) => s.closeSettings);
  const addProjectOpen = useWorkbenchUiStore((s) => s.addProjectOpen);
  const closeAddProject = useWorkbenchUiStore((s) => s.closeAddProject);
  const skillsOpen = useWorkbenchUiStore((s) => s.skillsOpen);
  const closeSkills = useWorkbenchUiStore((s) => s.closeSkills);
  const memoryOpen = useWorkbenchUiStore((s) => s.memoryOpen);
  const closeMemory = useWorkbenchUiStore((s) => s.closeMemory);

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
      <SettingsDialog
        isOpen={settingsOpen}
        onClose={closeSettings}
        onSaved={() => setStreamError(null)}
      />
      <AddProjectDialog
        isOpen={addProjectOpen}
        workspacePath={workspacePath}
        onClose={closeAddProject}
        onSelectProject={selectProject}
        onAddProject={addProject}
      />
      <SkillsDialog
        isOpen={skillsOpen}
        workspacePath={workspacePath}
        projectId={activeProjectId}
        onClose={closeSkills}
      />
      <ProjectMemoryDialog
        isOpen={memoryOpen}
        workspacePath={workspacePath}
        workspaceName={workspaceInfo?.name}
        onClose={closeMemory}
      />
    </AppErrorBoundary>
  );
}
