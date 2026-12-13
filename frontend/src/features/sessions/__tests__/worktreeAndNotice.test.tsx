import { Theme } from "@astryxdesign/core/theme";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { ShellApprovalCard } from "../components/ShellApprovalCard";
import { classifyAttachmentFile } from "../components/ComposerAttachmentTray";
import { UserMessageBubble } from "../components/UserMessageBubble";
import { useSkillsStore } from "@/features/skills";
import { workspaceApi, useWorkspaceStore } from "@/features/workspace";
import {
  removeSession,
  resetAllStores,
  sendMessage,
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

  it("shows Local|Worktree selector in footer only for empty git sessions and calls worktree API", async () => {
    const enableSpy = vi.spyOn(sessionsApi, "enableWorktree").mockResolvedValue({
      ...EMPTY_LOCAL_SESSION,
      workspace_kind: "worktree",
      workspace_path: "/data/worktrees/sess-1",
      source_workspace_path: "/repo",
      worktree_branch: "worktree-sess-1",
    });

    renderShell();

    // Footer dropdown is visible for empty git session
    const wsBtn = screen.getByRole("button", { name: "Local" });
    fireEvent.click(wsBtn);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Worktree/ }));

    await waitFor(() => expect(enableSpy).toHaveBeenCalledWith("sess-1"));
    await waitFor(() => expect(screen.getByText("worktree-sess-1")).toBeTruthy());

    // Once messages exist, footer workspace selector disappears while header badge stays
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
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Local" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Worktree" })).toBeNull();
    });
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
      await waitFor(() => expect(screen.getByText("Workspace write lease timed out")).toBeTruthy());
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

    await waitFor(() => expect(screen.queryByText("Workspace write lease timed out")).toBeNull());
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

    expect(await screen.findByText("Merge conflicts detected")).toBeTruthy();
    const submitBtn = screen.getByRole("button", { name: "Squash & Merge" });
    expect(submitBtn.getAttribute("aria-disabled") === "true" || (submitBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(submitBtn);
    expect(mergeSpy).not.toHaveBeenCalled();
  });

  it("renders ShellApprovalCard for mcp_tool_approval and file_approval interrupts with 3 actions", () => {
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
    expect(screen.getByText("MCP server: demo")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onResume).toHaveBeenCalledWith("approve");
    fireEvent.click(screen.getByRole("button", { name: "Allow for session" }));
    expect(onResume).toHaveBeenCalledWith("approve_session");
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(onResume).toHaveBeenCalledWith("deny");

    act(() => {
      useSessionsStore.setState({
        activeSession: {
          ...EMPTY_LOCAL_SESSION,
          status: "awaiting_approval",
          pending_interrupt: {
            kind: "file_approval",
            summary: "Approve edit: src/app.ts",
            command: "edit_file src/app.ts",
            workspace: "/repo",
          },
        },
      });
    });
    expect(screen.getByText("File edit approval")).toBeTruthy();
  });

  it("renders mixed image thumbnails and text file tokens in UserMessageBubble and validates file types", () => {
    expect(classifyAttachmentFile(new File(["png"], "shot.png", { type: "image/png" }))).toEqual({
      ok: true,
      kind: "image",
    });
    expect(classifyAttachmentFile(new File(["# notes"], "notes.md", { type: "text/markdown" }))).toEqual({
      ok: true,
      kind: "text",
    });
    expect(classifyAttachmentFile(new File(["print(1)"], "app.py", { type: "" }))).toEqual({
      ok: true,
      kind: "text",
    });
    expect(classifyAttachmentFile(new File(["bin"], "payload.exe", { type: "application/octet-stream" })).ok).toBe(
      false,
    );

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <UserMessageBubble
          message={{
            id: "u-mix",
            session_id: "sess-1",
            role: "user",
            content: "Review attached files",
            thinking: "",
            tool_calls: [],
            created_at: "2026-12-11T00:00:00Z",
            attachments: [
              {
                id: "att-img",
                kind: "image",
                filename: "screen.png",
                mime_type: "image/png",
                size_bytes: 120,
                url: "/api/sessions/sess-1/attachments/att-img",
              },
              {
                id: "att-txt",
                kind: "text",
                filename: "notes.md",
                mime_type: "text/plain",
                size_bytes: 45,
                url: "/api/sessions/sess-1/attachments/att-txt",
              },
            ],
          }}
        />
      </Theme>,
    );

    expect(screen.getAllByAltText("screen.png").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("notes.md")).toBeInTheDocument();
  });
});
