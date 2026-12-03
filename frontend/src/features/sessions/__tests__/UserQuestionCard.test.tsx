import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { Composer } from "../components/Composer";
import { useSessionsStore } from "../store";
import type { PendingInterrupt } from "../types";

function renderComposerWithInterrupt(pendingInterrupt: PendingInterrupt | null) {
  const session = {
    id: "sess-q1",
    project_id: "proj-1",
    title: "Plan Clarification",
    workspace_path: "/repo",
    mode: "plan" as const,
    status: pendingInterrupt ? ("awaiting_approval" as const) : ("idle" as const),
    pending_interrupt: pendingInterrupt,
    created_at: "2026-11-23T00:00:00Z",
    updated_at: "2026-11-23T00:00:00Z",
  };
  useSessionsStore.setState({
    sessions: [session],
    activeSession: session,
    mode: "plan",
  });
  const resumeInterrupt = vi.fn().mockResolvedValue(undefined);
  const rendered = render(
    <Theme theme={themes[defaultThemeSlug]}>
      <Composer
        pinnedSkills={[]}
        onUnpinSkill={vi.fn()}
        onSetMode={vi.fn().mockResolvedValue(undefined)}
        onSendMessage={vi.fn().mockResolvedValue(undefined)}
        onEnqueueMessage={vi.fn().mockResolvedValue(undefined)}
        onSteerMessage={vi.fn().mockResolvedValue(undefined)}
        onSteerQueuedMessage={vi.fn().mockResolvedValue(undefined)}
        onSendQueuedMessageNow={vi.fn().mockResolvedValue(undefined)}
        onEditQueuedMessage={vi.fn()}
        onRemoveQueuedMessage={vi.fn()}
        onStopStream={vi.fn()}
        onResumeInterrupt={resumeInterrupt}
      />
    </Theme>,
  );
  return { ...rendered, resumeInterrupt };
}

describe("UserQuestionCard docked above Composer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useSessionsStore.getState().reset();
  });

  it("renders neutral Kbd keycaps, (Recommended) options, inline Other + actions, collapse toggle, and keyboard shortcuts", () => {
    const { container, resumeInterrupt } = renderComposerWithInterrupt({
      kind: "user_question",
      summary: "어떤 저장소를 사용할까요?",
      questions: [
        {
          question: "어떤 저장소를 사용할까요?",
          options: [
            {
              label: "SQLite 로컬 저장",
              description: "별도 서버 없이 즉시 동작",
              recommended: true,
            },
            { label: "PostgreSQL 외부 DB" },
          ],
        },
      ],
    });

    expect(screen.getByText("어떤 저장소를 사용할까요?")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "1" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "2" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "3" })).toBeInTheDocument();
    expect(container.querySelector(".astryx-card")?.querySelectorAll("kbd")).toHaveLength(3);

    const recOption = screen.getByRole("button", {
      name: /\(Recommended\) SQLite 로컬 저장/i,
    });
    expect(recOption).toBeInTheDocument();

    const submitBtn = screen.getByRole("button", { name: "Submit" });
    expect(submitBtn).toHaveAttribute("aria-disabled", "true");

    fireEvent.keyDown(window, { key: "1" });
    expect(recOption).toHaveAttribute("aria-current", "true");
    expect(container.querySelector('[data-variant="info"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Collapse question" }));
    expect(
      screen.queryByRole("list", { name: "어떤 저장소를 사용할까요?" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expand question" }));
    expect(
      screen.getByRole("list", { name: "어떤 저장소를 사용할까요?" }),
    ).toBeInTheDocument();

    const skipBtn = screen.getByRole("button", { name: "Skip" });
    fireEvent.keyDown(skipBtn, { key: "Enter" });
    expect(resumeInterrupt).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Enter" });
    expect(resumeInterrupt).toHaveBeenCalledWith("answer", undefined, [
      {
        question: "어떤 저장소를 사용할까요?",
        selected_option: "SQLite 로컬 저장",
        skipped: false,
      },
    ]);
  });

  it("supports multi-question 1/2 stepping, Back, and IME-safe Enter in Other input", () => {
    const { resumeInterrupt } = renderComposerWithInterrupt({
      kind: "user_question",
      summary: "질문 1",
      questions: [
        {
          question: "질문 1: 테마 스타일은?",
          options: [
            { label: "다크 코드 카드", recommended: true },
            { label: "라이트 적응형" },
          ],
        },
        {
          question: "질문 2: 배포 대상은?",
          options: [
            { label: "로컬 WSL", recommended: true },
            { label: "Docker 컨테이너" },
          ],
        },
      ],
    });

    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /다크 코드 카드/i }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText("질문 2: 배포 대상은?")).toBeInTheDocument();

    const otherInput = screen.getByPlaceholderText("Other (write your answer)");
    fireEvent.keyDown(window, { key: "3" });
    expect(document.activeElement).toBe(otherInput);

    fireEvent.change(otherInput, { target: { value: "사내 Kubernetes 클러스터" } });

    fireEvent.keyDown(otherInput, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(resumeInterrupt).not.toHaveBeenCalled();

    fireEvent.keyDown(otherInput, { key: "Enter", isComposing: false, keyCode: 13 });
    expect(resumeInterrupt).toHaveBeenCalledWith("answer", undefined, [
      {
        question: "질문 1: 테마 스타일은?",
        selected_option: "다크 코드 카드",
        skipped: false,
      },
      {
        question: "질문 2: 배포 대상은?",
        custom_text: "사내 Kubernetes 클러스터",
        skipped: false,
      },
    ]);
  });

  it("calls resumeInterrupt(skip) when Skip or Dismiss (×) is clicked", () => {
    const { resumeInterrupt } = renderComposerWithInterrupt({
      kind: "user_question",
      summary: "테스트 프레임워크는?",
      questions: [
        {
          question: "테스트 프레임워크는?",
          options: [
            { label: "pytest", recommended: true },
            { label: "unittest" },
          ],
        },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss question" }));
    expect(resumeInterrupt).toHaveBeenCalledWith("skip", undefined, [
      { question: "테스트 프레임워크는?", skipped: true },
    ]);
  });
});
