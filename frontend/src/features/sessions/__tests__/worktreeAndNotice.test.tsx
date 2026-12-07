import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { useAgentStore } from "@/features/agent";
import { artifactsApi } from "@/features/agent";
import { useProjectsStore } from "@/features/workspace";
import {
  sessionsApi,
  useSessionsStore,
  type Session,
} from "@/features/sessions";
import { WorkspaceModePicker } from "../components/WorkspaceModePicker";
import { ShellApprovalCard } from "../components/ShellApprovalCard";
import { useSkillsStore } from "@/features/skills";
import { workspaceApi, useWorkspaceStore } from "@/features/workspace";
import {
  removeSession,
  resetAllStores,
  sendMessage,
  setSessionWorkspaceMode,
} from "@/app/orchestration/workbenchActions";
import { WorkspaceShell } from "@/app/shell/WorkspaceShell";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";
import { ApiError } from "@/shared/http";

const GIT_PROJECT = {
  id: "proj-git",
  name: "repo",
  path: "/repo",
  is_git_repo: true,
  branch: "main",
  created_at: "2026-12-03T00:00:00Z",
  updated_at: "2026-12-03T00:00:00Z",
};

const EMPTY_LOCAL_SESSION: Session = {
  id: "sess-1",
  project_id: "proj-git",
  title: "New Session",
  workspace_path: "/repo",
  workspace_kind: "local",
  mode: "auto",
  status: "idle",
  pending_interrupt: null,
  created_at: "2026-12-03T00:00:00Z",
  updated_at: "2026-12-03T00:00:00Z",
};

function renderShell() {
  return render(
    <Theme theme={themes[defaultThemeSlug]}>
      <WorkspaceShell />
    </Theme>,
  );
}

describe("worktree UX, dirty delete dialog, and workspace_busy notices", () => {
  beforeEach(() => {
    resetAllStores();
    vi.restoreAllMocks();
    useProjectsStore.setState({
      projects: [GIT_PROJECT],
      activeProjectId: GIT_PROJECT.id,
    });
    useWorkspaceStore.setState({
      workspacePath: "/repo",
      workspaceInfo: { path: "/repo", name: "repo", is_git_repo: true, branch: "main" },
    });
    useSessionsStore.setState({
      sessions: [EMPTY_LOCAL_SESSION],
      activeSession: EMPTY_LOCAL_SESSION,
      messages: [],
      mode: "auto",
    });
    localStorage.setItem(
      "llm.settings.v1",
      JSON.stringify({
        baseUrl: "http://127.0.0.1:8001/v1",
        model: "mock-model",
        apiKey: "sk-test",
        enableThinking: false,
      }),
    );
    useAgentStore.getState().hydrateSettings();
    vi.spyOn(artifactsApi, "listArtifacts").mockResolvedValue({ artifacts: [], walkthrough_plan: null });
    vi.spyOn(workspaceApi, "validateWorkspace").mockImplementation(async (p) => ({
      path: p,
      name: "repo",
      is_git_repo: true,
      branch: p.includes("worktrees") ? "worktree-sess-1" : "main",
    }));
    vi.spyOn(workspaceApi, "getWorkspaceDiff").mockImplementation(async (p) => ({
      workspace_path: p,
      branch: "main",
      git_head: "abc",
      files: [],
    }));
    vi.spyOn(useSkillsStore.getState(), "refreshInstalledSkills").mockResolvedValue(undefined);
  });

  it("shows Local|Worktree picker only for empty git sessions and calls worktree API", async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <WorkspaceModePicker value="local" onChange={onChange} />
      </Theme>,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Worktree" }));
    expect(onChange).toHaveBeenCalledWith("worktree");
    rerender(<Theme theme={themes[defaultThemeSlug]}><WorkspaceShell /></Theme>);

    // Picker is visible for empty git session
    expect(screen.getByRole("radiogroup", { name: "Session workspace mode" })).toBeTruthy();

    const enableSpy = vi.spyOn(sessionsApi, "enableWorktree").mockResolvedValue({
      ...EMPTY_LOCAL_SESSION,
      workspace_kind: "worktree",
      workspace_path: "/data/worktrees/sess-1",
      source_workspace_path: "/repo",
      worktree_branch: "worktree-sess-1",
    });
    await setSessionWorkspaceMode("sess-1", "worktree");
    expect(enableSpy).toHaveBeenCalledWith("sess-1");
    await waitFor(() => expect(screen.getByText("worktree-sess-1")).toBeTruthy());

    // Once messages exist, picker disappears while badge stays
    useSessionsStore.getState().setMessages([
      {
        id: "m1",
        session_id: "sess-1",
        role: "user",
        content: "Hi",
        thinking: "",
        tool_calls: [],
        created_at: "2026-12-03T00:00:01Z",
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("radiogroup", { name: "Session workspace mode" })).toBeNull(),
    );
    expect(screen.getByText("worktree-sess-1")).toBeTruthy();
  });

  it("opens WorktreeDeleteDialog on 409 WORKTREE_HAS_CHANGES and retries with keep/remove", async () => {
    const wtSession: Session = {
      ...EMPTY_LOCAL_SESSION,
      workspace_kind: "worktree",
      workspace_path: "/data/worktrees/sess-1",
      worktree_branch: "worktree-sess-1",
    };
    useSessionsStore.setState({ sessions: [wtSession], activeSession: wtSession });

    const delSpy = vi
      .spyOn(sessionsApi, "deleteSession")
      .mockRejectedValueOnce(
        new ApiError(409, "WORKTREE_HAS_CHANGES", "Unsaved worktree changes", {
          branch: "worktree-sess-1",
          worktree_path: "/data/worktrees/sess-1",
          changed_files: 2,
          ahead: 1,
        }),
      )
      .mockResolvedValue(undefined);
    vi.spyOn(sessionsApi, "createSession").mockResolvedValue({ ...EMPTY_LOCAL_SESSION, id: "sess-new" });
    vi.spyOn(sessionsApi, "getSession").mockResolvedValue({
      session: { ...EMPTY_LOCAL_SESSION, id: "sess-new" },
      messages: [],
      has_more_messages: false,
    });

    renderShell();
    await removeSession("sess-1");
    expect(delSpy).toHaveBeenCalledWith("sess-1", undefined);
    expect(useWorkbenchUiStore.getState().pendingWorktreeDelete?.branch).toBe("worktree-sess-1");

    await waitFor(() =>
      expect(screen.getByText(/Keep or remove worktree "worktree-sess-1"\?/)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep worktree" }));
    await waitFor(() => expect(delSpy).toHaveBeenCalledWith("sess-1", "keep"));
    expect(useWorkbenchUiStore.getState().pendingWorktreeDelete).toBeNull();
  });

  it("sets workspace_busy notice banner during stream and clears it on run completion", async () => {
    vi.spyOn(sessionsApi, "streamMessage").mockImplementation(async (_sid, _b, _s, _sig, onEvent) => {
      onEvent({
        event: "workspace_busy",
        data: { blocking_session_id: "sess-blocker", workspace_path: "/repo" },
      });
      await waitFor(() => expect(screen.getByText("동시 쓰기 대기 초과")).toBeTruthy());
      onEvent({ event: "done", data: { session_id: "sess-1" } });
    });
    vi.spyOn(sessionsApi, "listSessions").mockResolvedValue([EMPTY_LOCAL_SESSION]);
    vi.spyOn(sessionsApi, "getSession").mockResolvedValue({
      session: EMPTY_LOCAL_SESSION,
      messages: [],
      has_more_messages: false,
    });

    renderShell();
    await sendMessage("Edit file while busy");

    await waitFor(() => expect(screen.queryByText("동시 쓰기 대기 초과")).toBeNull());
    expect(useSessionsStore.getState().noticeBySession["sess-1"]).toBeUndefined();
  });

  it("opens WorktreeMergeDialog, previews changes, and submits squash merge", async () => {
    const wtSession: Session = {
      ...EMPTY_LOCAL_SESSION,
      title: "Fix login",
      workspace_kind: "worktree",
      workspace_path: "/data/worktrees/sess-1",
      source_workspace_path: "/repo",
      worktree_branch: "worktree-sess-1",
    };
    useSessionsStore.setState({ sessions: [wtSession], activeSession: wtSession });

    const previewSpy = vi.spyOn(sessionsApi, "previewWorktreeMerge").mockResolvedValue({
      branch: "worktree-sess-1",
      target_branch: "main",
      target_path: "/repo",
      uncommitted_files: ["src/login.ts"],
      ahead_commits: 1,
      behind_commits: 0,
      target_dirty: false,
      has_conflicts: false,
      conflict_files: [],
      diff_stat: " src/login.ts | 12 ++++++++++++\n 1 file changed, 12 insertions(+)",
      can_merge: true,
      suggested_commit_message: "Fix login",
    });
    const mergeSpy = vi.spyOn(sessionsApi, "mergeWorktree").mockResolvedValue({
      session: {
        ...EMPTY_LOCAL_SESSION,
        title: "Fix login",
        workspace_kind: "local",
        workspace_path: "/repo",
      },
      merged_commit: "abc1234",
      target_branch: "main",
      strategy: "squash",
      cleaned_up: true,
    });

    renderShell();
    expect(screen.queryByText("Merge")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Merge worktree" }));

    await waitFor(() => expect(previewSpy).toHaveBeenCalledWith("sess-1"));
    expect(await screen.findByText("Merge Worktree")).toBeTruthy();
    expect(await screen.findByText("1 uncommitted")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Squash & Merge" }));
    await waitFor(() =>
      expect(mergeSpy).toHaveBeenCalledWith("sess-1", {
        strategy: "squash",
        commit_message: "Fix login",
        cleanup: true,
      }),
    );
    await waitFor(() =>
      expect(useSessionsStore.getState().activeSession?.workspace_kind).toBe("local"),
    );
  });

  it("disables merge submission when WorktreeMergeDialog detects conflicts", async () => {
    const wtSession: Session = {
      ...EMPTY_LOCAL_SESSION,
      workspace_kind: "worktree",
      workspace_path: "/data/worktrees/sess-1",
      source_workspace_path: "/repo",
      worktree_branch: "worktree-sess-1",
    };
    useSessionsStore.setState({ sessions: [wtSession], activeSession: wtSession });

    vi.spyOn(sessionsApi, "previewWorktreeMerge").mockResolvedValue({
      branch: "worktree-sess-1",
      target_branch: "main",
      target_path: "/repo",
      uncommitted_files: ["README.md"],
      ahead_commits: 0,
      behind_commits: 1,
      target_dirty: false,
      has_conflicts: true,
      conflict_files: ["README.md"],
      diff_stat: "",
      can_merge: false,
      suggested_commit_message: "Merge worktree-sess-1",
    });

    const mergeSpy = vi.spyOn(sessionsApi, "mergeWorktree");
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Merge worktree" }));

    expect(await screen.findByText("병합 충돌이 감지되었습니다")).toBeTruthy();
    const submitBtn = screen.getByRole("button", { name: "Squash & Merge" });
    expect(submitBtn.getAttribute("aria-disabled") === "true" || (submitBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(submitBtn);
    expect(mergeSpy).not.toHaveBeenCalled();
  });

  it("renders ShellApprovalCard for mcp_tool_approval interrupts", () => {
    useSessionsStore.setState({
      activeSession: {
        ...EMPTY_LOCAL_SESSION,
        status: "awaiting_approval",
        pending_interrupt: {
          kind: "mcp_tool_approval",
          summary: "MCP tool approval: demo / delete_record",
          command: '{\n  "record_id": "rec-7"\n}',
          workspace: "demo",
          reason: "External MCP tool requires approval.",
        },
      },
      isStreaming: false,
    });
    const onResume = vi.fn().mockResolvedValue(undefined);
    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <ShellApprovalCard workspacePath="/repo" onResumeInterrupt={onResume} />
      </Theme>,
    );

    expect(screen.getByText("MCP tool approval: demo / delete_record")).toBeTruthy();
    expect(screen.getByText("MCP Server: demo")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onResume).toHaveBeenCalledWith("approve");
  });
});
