import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ColorModeProvider } from "@/shared/colorMode";
import type { Session, SessionAttentionKind } from "@/features/sessions";
import type { Project } from "@/features/workspace";
import { SidebarInboxStrip } from "../shell/SidebarInboxStrip";

function makeSession(overrides: Partial<Session> & { id: string }): Session {
  return {
    workspace_path: "/repo/a",
    project_id: "p-1",
    workspace_kind: "local",
    worktree_branch: null,
    title: `Session ${overrides.id}`,
    mode: "ask",
    status: "idle",
    pending_interrupt: null,
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

const PROJECTS: Project[] = [
  {
    id: "p-1",
    name: "Project Alpha",
    path: "/repo/a",
    is_git_repo: true,
    branch: "main",
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
  },
];

describe("SidebarInboxStrip", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("renders nothing when all sessions are idle and there is no unread attention", () => {
    const { container } = render(
      <ColorModeProvider>
        <SidebarInboxStrip
          sessions={[makeSession({ id: "s1", status: "idle" })]}
          projects={PROJECTS}
          activeSessionId="s1"
          unreadAttentionBySession={{}}
          onSelectSession={vi.fn()}
        />
      </ColorModeProvider>,
    );
    expect(container.textContent).toBe("");
  });

  it("orders awaiting_approval, running, error, and completed entries by priority and handles selection", () => {
    const onSelectSession = vi.fn();
    const sessions = [
      makeSession({ id: "done", title: "Done Task", status: "idle" }),
      makeSession({ id: "run", title: "Running Task", status: "running" }),
      makeSession({ id: "wait", title: "Needs Approval", status: "awaiting_approval" }),
      makeSession({ id: "err", title: "Errored Task", status: "error" }),
    ];
    const unread: Record<string, SessionAttentionKind> = { done: "completed" };

    render(
      <ColorModeProvider>
        <SidebarInboxStrip
          sessions={sessions}
          projects={PROJECTS}
          activeSessionId={null}
          unreadAttentionBySession={unread}
          onSelectSession={onSelectSession}
        />
      </ColorModeProvider>,
    );

    expect(screen.getByText("Inbox")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();

    const buttons = screen
      .getAllByRole("button")
      .filter((b) =>
        ["Needs Approval", "Running Task", "Errored Task", "Done Task"].some((t) =>
          b.textContent?.includes(t),
        ),
      );
    expect(buttons.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Needs Approval"),
      expect.stringContaining("Running Task"),
      expect.stringContaining("Errored Task"),
      expect.stringContaining("Done Task"),
    ]);

    fireEvent.click(screen.getByText("Needs Approval"));
    expect(onSelectSession).toHaveBeenCalledWith("wait");
  });

  it("toggles desktop notifications preference cleanly", async () => {
    render(
      <ColorModeProvider>
        <SidebarInboxStrip
          sessions={[makeSession({ id: "wait", title: "Needs Approval", status: "awaiting_approval" })]}
          projects={PROJECTS}
          activeSessionId={null}
          unreadAttentionBySession={{}}
          onSelectSession={vi.fn()}
        />
      </ColorModeProvider>,
    );

    const toggleBtn = screen.getByRole("button", { name: "Enable desktop notifications" });
    fireEvent.click(toggleBtn);
    await waitFor(() =>
      expect(window.localStorage.getItem("ui.desktop_notifications")).toBe("true"),
    );

    const disableBtn = screen.getByRole("button", { name: "Disable desktop notifications" });
    fireEvent.click(disableBtn);
    expect(window.localStorage.getItem("ui.desktop_notifications")).toBe("false");
  });
});
