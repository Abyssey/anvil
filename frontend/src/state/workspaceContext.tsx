import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, apiClient } from "../api/client";
import type {
  ArtifactBundle, ArtifactDoc, ArtifactKind, ChatMessage, InstalledSkill, ModelStepMetric,
  PendingInterrupt, Project, QuestionAnswer, QueuedPrompt, RunMode, Session, StreamEvent,
  ToolCallRecord, UserQuestionItem, WorkspaceDiff, WorkspaceInfo,
} from "../api/types";
import { clearLLMSettings, isLLMConfigured, loadLLMSettings, saveLLMSettings, type LLMSettings } from "./settings";

export type RightDrawerTab = "artifacts" | "files" | "diff" | null;
export type WorkspaceView = "chat" | "split" | "trail";
export type ResumeDecision = "approve" | "revise" | "deny" | "answer" | "skip";

export interface TrailCameraState {
  zoom: number; panX: number; panY: number; userAdjusted: boolean; autoFollow: boolean;
}

export interface StreamingAssistantDraft {
  content: string; thinking: string; toolCalls: ToolCallRecord[]; steps?: ModelStepMetric[];
  startedAtMs: number; textSplitAfterIndices?: number[]; hasTrailingAssistantText?: boolean;
  stepThinkingCursor?: number;
}

export interface WorkspaceState {
  settings: LLMSettings; settingsOpen: boolean; addProjectOpen: boolean; skillsOpen: boolean; memoryOpen: boolean;
  installedSkills: InstalledSkill[]; pinnedSkills: string[]; projects: Project[]; activeProjectId: string | null;
  sessions: Session[]; activeSession: Session | null; messages: ChatMessage[]; turnDurationsMs: Record<string, number>;
  hasMoreMessages: boolean; isLoadingOlderMessages: boolean; streamingAssistant: StreamingAssistantDraft | null;
  isStreaming: boolean; mode: RunMode; workspacePath: string; workspaceInfo: WorkspaceInfo | null;
  workspaceError: string | null; artifacts: ArtifactBundle; diff: WorkspaceDiff | null;
  diffFocus: { path: string; hunkName?: string } | null; workspaceView?: WorkspaceView; rightDrawerTab: RightDrawerTab;
  activeArtifactTab: ArtifactKind; streamError: string | null; treeRevision: number;
  composerDraft?: string; rewoundDraft?: { text: string; seq: number } | null;
  queuedMessages?: QueuedPrompt[]; isQueuePaused?: boolean;
  trailFocusNode?: { nodeId: string; seq: number } | null;
}

export interface WorkspaceActions {
  openSettings: () => void; closeSettings: () => void; openAddProject: () => void; closeAddProject: () => void;
  openSkills: () => void; closeSkills: () => void; openMemory: () => void; closeMemory: () => void;
  refreshInstalledSkills: () => Promise<void>; pinSkill: (name: string) => void; unpinSkill: (name: string) => void;
  clearPinnedSkills: () => void; updateSettings: (next: LLMSettings) => void; clearSettings: () => void;
  addProject: (path: string) => Promise<void>; selectProject: (projectId: string) => Promise<void>;
  removeProject: (projectId: string) => Promise<void>; createNewSession: (projectId?: string) => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>; removeSession: (sessionId: string) => Promise<void>;
  setWorkspacePath: (path: string) => Promise<void>; setMode: (mode: RunMode) => Promise<void>;
  sendMessage: (content: string) => Promise<void>; enqueueMessage?: (content: string) => Promise<void>;
  steerMessage?: (content: string, explicitPinnedSkills?: string[]) => Promise<void>;
  steerQueuedMessage?: (queueId: string) => Promise<void>; sendQueuedMessageNow?: (queueId: string) => Promise<void>;
  editQueuedMessage?: (queueId: string) => void; removeQueuedMessage?: (queueId: string) => void;
  loadOlderMessages: () => Promise<void>; stopStream: () => void;
  resumeInterrupt: (decision: ResumeDecision, feedback?: string, answers?: QuestionAnswer[]) => Promise<void>;
  openRightDrawer: (tab: RightDrawerTab) => void; setWorkspaceView?: (view: WorkspaceView) => void;
  setActiveArtifactTab: (kind: ArtifactKind) => void; jumpToDiffHunk: (path: string, hunkName?: string) => Promise<void>;
  refreshDiff: () => Promise<void>; revertFromMessage: (messageId: string) => Promise<void>;
  revertDiffFiles: (files?: string[]) => Promise<void>;
  saveArtifactToWorkspace: (kind: ArtifactKind, relativePath: string) => Promise<string>;
  saveTraceReport?: (relativePath: string, content: string) => Promise<string>;
  setComposerDraft?: (draft: string) => void;
  dismissStreamError?: () => void;
  getTrailCamera?: (sessionId: string) => TrailCameraState | null;
  saveTrailCamera?: (sessionId: string, camera: TrailCameraState) => void;
  focusTrailNode?: (nodeId: string) => void;
}

export interface WorkspaceMeta { configured: boolean }
export interface WorkspaceContextValue { state: WorkspaceState; actions: WorkspaceActions; meta: WorkspaceMeta }

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);
const EMPTY_ARTIFACTS: ArtifactBundle = { artifacts: [], walkthrough_plan: null };
const MISSING_LLM_MSG = "Configure Endpoint URL, Model ID, and API Key in Settings.";
const SKIP_ANSWER = "(건너뜀 — 추천안으로 진행)";

export function useWorkspace(): WorkspaceContextValue {
  const ctx = use(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ctx;
}

const errMsg = (err: unknown, fallback: string): string => (err instanceof Error ? err.message : fallback);
const emptyDraft = (startedAtMs: number): StreamingAssistantDraft => ({
  content: "", thinking: "", toolCalls: [], steps: [], startedAtMs, textSplitAfterIndices: [], hasTrailingAssistantText: false,
});
const makeLocalUserMessage = (sessionId: string, content: string): ChatMessage => ({
  id: `local-${Date.now()}`, session_id: sessionId, role: "user", content, thinking: "", tool_calls: [], created_at: new Date().toISOString(),
});
const makeQueuedPrompt = (content: string, pinnedSkills: string[]): QueuedPrompt => ({
  id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, content, pinnedSkills, createdAt: new Date().toISOString(),
});
const upsertArtifactDoc = (bundle: ArtifactBundle, doc: ArtifactDoc): ArtifactBundle => ({
  ...bundle, artifacts: [...bundle.artifacts.filter((a) => a.kind !== doc.kind), doc],
});
const sessionMatchesProject = (s: Session, p: Pick<Project, "id" | "path">): boolean =>
  s.project_id === p.id || (!s.project_id && s.workspace_path === p.path);
const sessionsMatchingProject = (list: Session[], p: Pick<Project, "id" | "path">): Session[] =>
  list.filter((s) => sessionMatchesProject(s, p));
const projectForSession = (projects: Project[], s: Session): Project | undefined =>
  projects.find((p) => (s.project_id ? p.id === s.project_id : p.path === s.workspace_path));

function formatOptimisticQaSummary(questions: readonly UserQuestionItem[], decision: ResumeDecision, answers: readonly QuestionAnswer[]): string {
  if (decision === "skip" && answers.length === 0) {
    return questions.length === 1
      ? `Q. ${questions[0].question}\nA. ${SKIP_ANSWER}`
      : ["질문 건너뜀 (추천안으로 진행)", ...questions.map((q, i) => `${i + 1}. ${q.question}`)].join("\n");
  }
  const pairs = questions.map((item, idx) => {
    const ans = answers[idx] ?? answers.find((c) => c.question.trim() === item.question.trim());
    const a = !ans || ans.skipped ? SKIP_ANSWER : (ans.custom_text?.trim() || ans.selected_option?.trim() || SKIP_ANSWER);
    return { q: item.question, a };
  });
  return pairs.length === 1 ? `Q. ${pairs[0].q}\nA. ${pairs[0].a}` : pairs.map((p, i) => `${i + 1}. Q. ${p.q}\n   A. ${p.a}`).join("\n");
}

function parseLeadingSkillMentions(input: string, installed: InstalledSkill[]) {
  const names = new Set(installed.map((s) => s.name));
  const mentionedSkills: string[] = [];
  let remaining = input.trim();
  while (remaining.startsWith("/")) {
    const m = /^\/([a-z0-9][a-z0-9-]{0,63})(?:\s+(.*))?$/s.exec(remaining);
    if (!m || !names.has(m[1])) break;
    if (!mentionedSkills.includes(m[1])) mentionedSkills.push(m[1]);
    remaining = (m[2] ?? "").trim();
  }
  return { cleanedContent: remaining || input.trim(), mentionedSkills };
}

export function WorkspaceProvider({ children, initialValue }: { children: ReactNode; initialValue?: WorkspaceContextValue }) {
  return initialValue ? <WorkspaceContext value={initialValue}>{children}</WorkspaceContext> : <LiveWorkspaceProvider>{children}</LiveWorkspaceProvider>;
}

function LiveWorkspaceProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<LLMSettings>(loadLLMSettings);
  const [modals, setModals] = useState({ settings: false, addProject: false, skills: false, memory: false });
  const [installedSkills, setInstalledSkills] = useState<InstalledSkill[]>([]);
  const [pinnedSkills, setPinnedSkills] = useState<string[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [turnDurationsMs, setTurnDurationsMs] = useState<Record<string, number>>({});
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState(false);
  const [streamingAssistant, setStreamingAssistant] = useState<StreamingAssistantDraft | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [mode, setModeState] = useState<RunMode>("ask");
  const [workspacePath, setWorkspacePathState] = useState("");
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<ArtifactBundle>(EMPTY_ARTIFACTS);
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const [diffFocus, setDiffFocus] = useState<{ path: string; hunkName?: string } | null>(null);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("chat");
  const [rightDrawerTab, setRightDrawerTab] = useState<RightDrawerTab>("files");
  const [activeArtifactTab, setActiveArtifactTab] = useState<ArtifactKind>("walkthrough");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [treeRevision, setTreeRevision] = useState(0);
  const [composerDraft, setComposerDraft] = useState("");
  const [rewoundDraft, setRewoundDraft] = useState<{ text: string; seq: number } | null>(null);
  const [trailFocusNode, setTrailFocusNode] = useState<{ nodeId: string; seq: number } | null>(null);
  const [queuedBySession, setQueuedBySession] = useState<Record<string, QueuedPrompt[]>>({});
  const [queuePausedBySession, setQueuePausedBySession] = useState<Record<string, boolean>>({});
  const trailCamerasRef = useRef<Record<string, TrailCameraState>>({});

  const abortRef = useRef<AbortController | null>(null);
  const manualStopRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const loadSeqRef = useRef(0);
  const skillsSeqRef = useRef(0);
  const activeSessionRef = useRef<Session | null>(null);
  const isStreamingRef = useRef(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const queuedBySessionRef = useRef<Record<string, QueuedPrompt[]>>({});
  const queuePausedRef = useRef<Record<string, boolean>>({});
  const dispatchQueuedTurnRef = useRef<((s: Session, raw: string, pins?: string[]) => Promise<void>) | null>(null);

  const snapRef = useRef({ hasMoreMessages, workspacePath, installedSkills, pinnedSkills, projects, activeProjectId, sessions, mode, settings });
  snapRef.current = { hasMoreMessages, workspacePath, installedSkills, pinnedSkills, projects, activeProjectId, sessions, mode, settings };
  activeSessionRef.current = activeSession;
  isStreamingRef.current = isStreaming;
  messagesRef.current = messages;
  queuedBySessionRef.current = queuedBySession;
  queuePausedRef.current = queuePausedBySession;

  const setModal = useCallback((key: keyof typeof modals, open: boolean) => setModals((p) => ({ ...p, [key]: open })), []);

  const updateSessionQueue = useCallback((sessionId: string, updater: (prev: QueuedPrompt[]) => QueuedPrompt[]) => {
    const next = updater(queuedBySessionRef.current[sessionId] ?? []);
    queuedBySessionRef.current = { ...queuedBySessionRef.current, [sessionId]: next };
    setQueuedBySession((prev) => ({ ...prev, [sessionId]: next }));
  }, []);

  const setSessionQueuePaused = useCallback((sessionId: string, paused: boolean) => {
    queuePausedRef.current = { ...queuePausedRef.current, [sessionId]: paused };
    setQueuePausedBySession((prev) => ({ ...prev, [sessionId]: paused }));
  }, []);

  const applyActiveSession = useCallback((updated: Session) => {
    activeSessionRef.current = updated;
    setActiveSession(updated);
    setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  }, []);

  const resolveSkillPins = useCallback((trimmed: string, explicitPins?: string[]) => {
    const { installedSkills: inst, pinnedSkills: pinned } = snapRef.current;
    const { cleanedContent, mentionedSkills } = parseLeadingSkillMentions(trimmed, inst);
    const effectivePins = Array.from(new Set([...(explicitPins ?? pinned), ...mentionedSkills]));
    if (explicitPins === undefined && pinned.length > 0) setPinnedSkills([]);
    return { cleanedContent, effectivePins };
  }, []);

  const resetActiveSessionView = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    isStreamingRef.current = false;
    loadSeqRef.current += 1;
    loadingOlderRef.current = false;
    activeSessionRef.current = null;
    setActiveSession(null);
    setMessages([]);
    setTurnDurationsMs({});
    setStreamingAssistant(null);
    setIsStreaming(false);
    setArtifacts(EMPTY_ARTIFACTS);
    setDiff(null);
    setDiffFocus(null);
    setStreamError(null);
    setHasMoreMessages(false);
    setIsLoadingOlderMessages(false);
    setPinnedSkills([]);
    setComposerDraft("");
    setRewoundDraft(null);
    setTrailFocusNode(null);
  }, []);

  const refreshInstalledSkills = useCallback(async () => {
    const seq = ++skillsSeqRef.current;
    try {
      const list = await apiClient.listInstalledSkills(snapRef.current.workspacePath || undefined);
      if (seq === skillsSeqRef.current) setInstalledSkills(Array.isArray(list) ? list : []);
    } catch {
      if (seq === skillsSeqRef.current) setInstalledSkills([]);
    }
  }, []);

  useEffect(() => { void refreshInstalledSkills(); }, [workspacePath, refreshInstalledSkills]);

  const loadSessionDetail = useCallback(async (sessionId: string, knownProjects?: Project[]) => {
    const loadSeq = ++loadSeqRef.current;
    loadingOlderRef.current = false;
    setIsLoadingOlderMessages(false);
    const [detail, artBundle] = await Promise.all([apiClient.getSession(sessionId, 20), apiClient.listArtifacts(sessionId)]);
    if (loadSeq !== loadSeqRef.current) return;
    activeSessionRef.current = detail.session;
    setActiveSession(detail.session);
    setMessages(detail.messages);
    setHasMoreMessages(Boolean(detail.has_more_messages));
    setModeState(detail.session.mode);
    setWorkspacePathState(detail.session.workspace_path);
    setArtifacts(artBundle);
    setWorkspaceError(null);

    const matched = projectForSession(knownProjects ?? snapRef.current.projects, detail.session);
    if (matched) setActiveProjectId(matched.id);

    try {
      const [info, diffData] = await Promise.all([
        apiClient.validateWorkspace(detail.session.workspace_path),
        apiClient.getWorkspaceDiff(detail.session.workspace_path),
      ]);
      if (loadSeq !== loadSeqRef.current) return;
      setWorkspaceInfo(info);
      setDiff(diffData);
    } catch (err) {
      if (loadSeq !== loadSeqRef.current) return;
      setWorkspaceInfo(null);
      setWorkspaceError(errMsg(err, "Invalid workspace"));
    }
  }, []);

  const ensureProjectSession = useCallback(async (proj: Project, sessionPool: Session[], knownProjects?: Project[]) => {
    setActiveProjectId(proj.id);
    setWorkspacePathState(proj.path);
    const existing = sessionsMatchingProject(sessionPool, proj);
    if (existing.length > 0) {
      await loadSessionDetail(existing[0].id, knownProjects);
      return;
    }
    const created = await apiClient.createSession(proj.path, snapRef.current.mode, proj.id);
    setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
    await loadSessionDetail(created.id, knownProjects);
  }, [loadSessionDetail]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [projList, sessionList] = await Promise.all([apiClient.listProjects(), apiClient.listSessions()]);
        if (!active) return;
        setProjects(projList);
        if (sessionList.length > 0) {
          setSessions(sessionList);
          const matched = projectForSession(projList, sessionList[0]) ?? projList[0];
          if (matched) setActiveProjectId(matched.id);
          await loadSessionDetail(sessionList[0].id, projList);
        } else if (projList.length > 0) {
          setActiveProjectId(projList[0].id);
          const created = await apiClient.createSession(projList[0].path, "ask", projList[0].id);
          if (!active) return;
          setSessions([created]);
          await loadSessionDetail(created.id, projList);
        } else {
          const defaultWs = await apiClient.getDefaultWorkspace();
          if (!active) return;
          const createdProj = await apiClient.createProject(defaultWs.path);
          const createdSess = await apiClient.createSession(createdProj.path, "ask", createdProj.id);
          if (!active) return;
          setProjects([createdProj]);
          setActiveProjectId(createdProj.id);
          setSessions([createdSess]);
          await loadSessionDetail(createdSess.id, [createdProj]);
        }
      } catch (err) {
        if (active) setStreamError(errMsg(err, "Failed to initialize workspace"));
      }
    })();
    return () => { active = false; };
  }, [loadSessionDetail]);

  const defaultProject = () => {
    const { projects: ps, activeProjectId: pid } = snapRef.current;
    return ps.find((p) => p.id === pid) ?? ps[0];
  };

  const createNewSession = useCallback(async (projectId?: string) => {
    resetActiveSessionView();
    const { projects: ps, workspacePath: wp, mode: m } = snapRef.current;
    const targetProj = (projectId ? ps.find((p) => p.id === projectId) : undefined) ?? defaultProject();
    const created = await apiClient.createSession(targetProj?.path ?? (wp || undefined), m, targetProj?.id);
    if (targetProj) {
      setActiveProjectId(targetProj.id);
      setWorkspacePathState(targetProj.path);
    }
    setSessions((prev) => [created, ...prev]);
    await loadSessionDetail(created.id);
  }, [resetActiveSessionView, loadSessionDetail]);

  const selectProject = useCallback(async (projectId: string) => {
    const { projects: ps, activeProjectId: pid, sessions: ss } = snapRef.current;
    const targetProj = ps.find((p) => p.id === projectId);
    if (!targetProj || (targetProj.id === pid && activeSessionRef.current && sessionMatchesProject(activeSessionRef.current, targetProj))) return;
    resetActiveSessionView();
    setRightDrawerTab("files");
    setTreeRevision((n) => n + 1);
    await ensureProjectSession(targetProj, ss);
  }, [resetActiveSessionView, ensureProjectSession]);

  const addProject = useCallback(async (path: string) => {
    setWorkspaceError(null);
    resetActiveSessionView();
    const createdProj = await apiClient.createProject(path);
    const nextProjects = [createdProj, ...snapRef.current.projects.filter((p) => p.id !== createdProj.id)];
    setProjects(nextProjects);
    setRightDrawerTab("files");
    setTreeRevision((n) => n + 1);
    await ensureProjectSession(createdProj, snapRef.current.sessions, nextProjects);
  }, [resetActiveSessionView, ensureProjectSession]);

  const removeProject = useCallback(async (projectId: string) => {
    const { projects: ps, activeProjectId: pid, sessions: ss } = snapRef.current;
    const targetProj = ps.find((p) => p.id === projectId);
    const cur = activeSessionRef.current;
    const isRemovingActive = pid === projectId || Boolean(cur && (cur.project_id === projectId || (targetProj && sessionMatchesProject(cur, targetProj))));
    try {
      await apiClient.deleteProject(projectId);
    } catch (err) {
      setStreamError(errMsg(err, "Failed to remove project"));
      throw err;
    }
    if (isRemovingActive) resetActiveSessionView();
    const remProj = ps.filter((p) => p.id !== projectId);
    const remSess = ss.filter((s) => s.project_id !== projectId && !(targetProj && !s.project_id && s.workspace_path === targetProj.path));
    setProjects(remProj);
    setSessions(remSess);
    if (!isRemovingActive) return;
    if (remProj[0]) {
      await ensureProjectSession(remProj[0], remSess, remProj);
    } else {
      const refreshed = await apiClient.listProjects();
      setProjects(refreshed);
      if (refreshed[0]) await ensureProjectSession(refreshed[0], [], refreshed);
    }
  }, [resetActiveSessionView, ensureProjectSession]);

  const selectSession = useCallback(async (sessionId: string) => {
    if (activeSessionRef.current?.id === sessionId) { setStreamError(null); return; }
    resetActiveSessionView();
    await loadSessionDetail(sessionId);
  }, [resetActiveSessionView, loadSessionDetail]);

  const removeSession = useCallback(async (sessionId: string) => {
    const isRemovingActive = activeSessionRef.current?.id === sessionId;
    try {
      await apiClient.deleteSession(sessionId);
    } catch (err) {
      setStreamError(errMsg(err, "Failed to delete session"));
      throw err;
    }
    if (isRemovingActive) resetActiveSessionView();
    const remaining = snapRef.current.sessions.filter((s) => s.id !== sessionId);
    setSessions(remaining);
    if (!isRemovingActive) return;
    const proj = defaultProject();
    const fallback = (proj ? sessionsMatchingProject(remaining, proj)[0] : undefined) ?? remaining[0];
    if (fallback) {
      await loadSessionDetail(fallback.id);
    } else {
      const { workspacePath: wp, mode: m } = snapRef.current;
      const created = await apiClient.createSession(proj?.path ?? (wp || undefined), m, proj?.id);
      setSessions([created]);
      await loadSessionDetail(created.id);
    }
  }, [resetActiveSessionView, loadSessionDetail]);

  const setWorkspacePath = useCallback(async (nextPath: string) => {
    setWorkspaceError(null);
    try { await addProject(nextPath); } catch (err) { setWorkspaceError(errMsg(err, "Invalid workspace path")); }
  }, [addProject]);

  const setMode = useCallback(async (nextMode: RunMode) => {
    const prevMode = snapRef.current.mode;
    const cur = activeSessionRef.current;
    if (!cur) { setModeState(nextMode); return; }
    if (isStreamingRef.current || cur.pending_interrupt) return;
    setModeState(nextMode);
    try {
      const updated = await apiClient.updateSession(cur.id, { mode: nextMode });
      if (activeSessionRef.current?.id === updated.id) applyActiveSession(updated);
      else setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (err) {
      if (activeSessionRef.current?.id === cur.id) setModeState(cur.mode ?? prevMode);
      setStreamError(errMsg(err, "Failed to update execution mode"));
    }
  }, [applyActiveSession]);

  const runSSEStream = useCallback(async (url: string, body: Record<string, unknown>, targetSessionId: string, wsPath: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    manualStopRef.current = false;
    let segmentStartedAtMs = Date.now();
    let sawInterrupt = false, sawError = false, wasAborted = false;
    const toolStartedAt = new Map<string, number>();
    const existingIds = new Set(messagesRef.current.filter((m) => m.session_id === targetSessionId && !m.id.startsWith("local-")).map((m) => m.id));
    isStreamingRef.current = true;
    setIsStreaming(true);
    setStreamError(null);
    setStreamingAssistant(emptyDraft(segmentStartedAtMs));

    try {
      await apiClient.streamSSE(url, body, snapRef.current.settings, controller.signal, ({ event, data: d }: StreamEvent) => {
        if (activeSessionRef.current?.id !== targetSessionId) return;
        switch (event) {
          case "thinking":
            setStreamingAssistant((p) => (p ? { ...p, thinking: p.thinking + String(d.text ?? "") } : p));
            break;
          case "model_step":
            setStreamingAssistant((p) => {
              if (!p) return p;
              const serverThk = typeof d.thinking === "string" ? d.thinking : "";
              const slicedThk = p.thinking.slice(p.stepThinkingCursor ?? 0).trim();
              const stepThk = serverThk || slicedThk;
              return {
                ...p,
                stepThinkingCursor: p.thinking.length,
                steps: [...(p.steps ?? []), {
                  step_index: typeof d.step_index === "number" ? d.step_index : 1,
                  duration_ms: typeof d.duration_ms === "number" ? d.duration_ms : 0,
                  input_tokens: typeof d.input_tokens === "number" ? d.input_tokens : 0,
                  output_tokens: typeof d.output_tokens === "number" ? d.output_tokens : 0,
                  has_thinking: Boolean(d.has_thinking) || stepThk.length > 0,
                  thinking: stepThk || undefined,
                  tool_names: Array.isArray(d.tool_names) ? d.tool_names.map(String) : [],
                  tool_call_ids: Array.isArray(d.tool_call_ids) ? d.tool_call_ids.map(String) : [],
                  subagent: typeof d.subagent === "string" ? d.subagent : null,
                }],
              };
            });
            break;
          case "token": {
            const delta = String(d.text ?? "");
            setStreamingAssistant((p) => {
              if (!p) return p;
              const meaningful = delta.trim().length > 0;
              const splits = p.textSplitAfterIndices ?? [];
              const recordSplit = meaningful && p.toolCalls.length > 0 && splits[splits.length - 1] !== p.toolCalls.length;
              return {
                ...p,
                content: p.content + delta,
                textSplitAfterIndices: recordSplit ? [...splits, p.toolCalls.length] : splits,
                hasTrailingAssistantText: Boolean(p.hasTrailingAssistantText) || meaningful,
              };
            });
            break;
          }
          case "tool_start": {
            const id = String(d.id ?? "");
            if (id) toolStartedAt.set(id, Date.now());
            const rec: ToolCallRecord = {
              id, name: String(d.name ?? ""),
              args: typeof d.args === "object" && d.args !== null ? (d.args as Record<string, unknown>) : {},
              output: "", status: "running",
              subagent: typeof d.subagent === "string" ? d.subagent : null,
              parent_id: typeof d.parent_id === "string" ? d.parent_id : null,
              duration_ms: null,
            };
            setStreamingAssistant((p) => (p ? { ...p, toolCalls: [...p.toolCalls, rec], hasTrailingAssistantText: false } : p));
            break;
          }
          case "tool_end": {
            const id = String(d.id ?? "");
            const startedT = toolStartedAt.get(id);
            const duration_ms = typeof d.duration_ms === "number" ? d.duration_ms : (startedT !== undefined ? Math.max(0, Date.now() - startedT) : null);
            setStreamingAssistant((p) => p ? {
              ...p,
              toolCalls: p.toolCalls.map((tc) => tc.id === id ? { ...tc, output: String(d.output ?? ""), status: String(d.status ?? "success"), duration_ms } : tc),
            } : p);
            break;
          }
          case "steer_applied": {
            const segElapsed = Math.max(0, Date.now() - segmentStartedAtMs);
            segmentStartedAtMs = Date.now();
            toolStartedAt.clear();
            const flushed = typeof d.flushed_assistant === "object" && d.flushed_assistant !== null ? (d.flushed_assistant as unknown as ChatMessage) : null;
            const rawUsers = Array.isArray(d.user_messages) ? (d.user_messages as unknown as ChatMessage[]) : [];
            if (flushed?.id) {
              existingIds.add(flushed.id);
              setTurnDurationsMs((p) => ({ ...p, [flushed.id]: segElapsed }));
            }
            for (const u of rawUsers) if (u?.id) existingIds.add(u.id);
            if (flushed || rawUsers.length > 0) setMessages((p) => [...p, ...(flushed ? [flushed] : []), ...rawUsers]);
            setStreamingAssistant(emptyDraft(segmentStartedAtMs));
            break;
          }
          case "artifact_updated": {
            const doc = d as unknown as ArtifactDoc;
            setArtifacts((p) => upsertArtifactDoc(p, doc));
            setActiveArtifactTab(doc.kind);
            break;
          }
          case "interrupt": {
            sawInterrupt = true;
            const pending = d as unknown as PendingInterrupt;
            setActiveSession((p) => {
              if (!p || p.id !== targetSessionId) return p;
              const next: Session = { ...p, status: "awaiting_approval", pending_interrupt: pending };
              activeSessionRef.current = next;
              return next;
            });
            if (pending.kind === "plan_review") {
              setActiveArtifactTab("implementation_plan");
              setRightDrawerTab("artifacts");
            }
            break;
          }
          case "diff_changed":
            setTreeRevision((n) => n + 1);
            break;
          case "error":
            sawError = true;
            setSessionQueuePaused(targetSessionId, true);
            setStreamError(String(d.message ?? "Agent execution error"));
            break;
        }
      });
    } catch (err) {
      if (activeSessionRef.current?.id !== targetSessionId) return;
      if (err instanceof DOMException && err.name === "AbortError") {
        wasAborted = true;
        if (manualStopRef.current) setSessionQueuePaused(targetSessionId, true);
      } else {
        sawError = true;
        setSessionQueuePaused(targetSessionId, true);
        if (err instanceof ApiError && err.code === "LLM_SETTINGS_REQUIRED") setModal("settings", true);
        setStreamError(errMsg(err, "Streaming error"));
      }
    } finally {
      const elapsedMs = Math.max(0, Date.now() - segmentStartedAtMs);
      if (abortRef.current === controller) abortRef.current = null;
      if (activeSessionRef.current?.id !== targetSessionId) {
        void apiClient.listSessions().then(setSessions).catch(() => undefined);
      } else {
        isStreamingRef.current = false;
        setIsStreaming(false);
        setStreamingAssistant(null);
        setTreeRevision((n) => n + 1);
        const [refreshedList, detail, artBundle, diffData] = await Promise.all([
          apiClient.listSessions().catch(() => null),
          apiClient.getSession(targetSessionId, 20).catch(() => null),
          apiClient.listArtifacts(targetSessionId).catch(() => null),
          wsPath ? apiClient.getWorkspaceDiff(wsPath).catch(() => null) : Promise.resolve(null),
        ]);
        if (refreshedList) setSessions(refreshedList);
        if (activeSessionRef.current?.id === targetSessionId) {
          if (detail) {
            activeSessionRef.current = detail.session;
            setActiveSession(detail.session);
            const persisted = [...detail.messages].reverse().find((m) => m.role === "assistant" && !existingIds.has(m.id));
            if (persisted) setTurnDurationsMs((p) => ({ ...p, [persisted.id]: elapsedMs }));
            const detailIds = new Set(detail.messages.map((m) => m.id));
            const olderPrefix = messagesRef.current.filter((m) => m.session_id === targetSessionId && !m.id.startsWith("local-") && !detailIds.has(m.id));
            const merged = [...olderPrefix, ...detail.messages];
            messagesRef.current = merged;
            setMessages(merged);
            setHasMoreMessages((p) => (olderPrefix.length > 0 ? p : Boolean(detail.has_more_messages)));
          }
          if (artBundle) setArtifacts(artBundle);
          if (diffData) setDiff(diffData);
          if (!wasAborted && !sawError && !sawInterrupt && detail?.session.status === "idle" && !queuePausedRef.current[targetSessionId]) {
            const nextItem = (queuedBySessionRef.current[targetSessionId] ?? [])[0];
            if (nextItem) {
              updateSessionQueue(targetSessionId, (p) => p.slice(1));
              void dispatchQueuedTurnRef.current?.(detail.session, nextItem.content, nextItem.pinnedSkills);
            }
          }
        }
      }
    }
  }, [setModal, setSessionQueuePaused, updateSessionQueue]);

  const requireConfiguredLLM = useCallback((withError: boolean): boolean => {
    if (isLLMConfigured(snapRef.current.settings)) return true;
    setModal("settings", true);
    if (withError) setStreamError(MISSING_LLM_MSG);
    return false;
  }, [setModal]);

  const dispatchTurnForSession = useCallback(async (targetSession: Session, rawContent: string, explicitPinnedSkills?: string[]) => {
    const trimmed = rawContent.trim();
    if (!trimmed || isStreamingRef.current || !requireConfiguredLLM(true)) return;
    const { cleanedContent, effectivePins } = resolveSkillPins(trimmed, explicitPinnedSkills);
    setMessages((p) => [...p, makeLocalUserMessage(targetSession.id, trimmed)]);
    await runSSEStream(
      `/api/sessions/${encodeURIComponent(targetSession.id)}/messages/stream`,
      { content: cleanedContent, mode: snapRef.current.mode, pinned_skills: effectivePins },
      targetSession.id,
      targetSession.workspace_path,
    );
  }, [requireConfiguredLLM, resolveSkillPins, runSSEStream]);
  dispatchQueuedTurnRef.current = dispatchTurnForSession;

  const sendMessage = useCallback(async (content: string, explicitPinnedSkills?: string[]) => {
    const trimmed = content.trim();
    if (!trimmed || isStreamingRef.current || !requireConfiguredLLM(true)) return;
    let target = activeSessionRef.current;
    if (!target) {
      const proj = defaultProject();
      const { workspacePath: wp, mode: m } = snapRef.current;
      target = await apiClient.createSession(proj?.path ?? (wp || undefined), m, proj?.id);
      activeSessionRef.current = target;
      setActiveSession(target);
      setSessions((p) => [target as Session, ...p]);
    }
    await dispatchTurnForSession(target, trimmed, explicitPinnedSkills);
  }, [requireConfiguredLLM, dispatchTurnForSession]);

  const enqueueMessage = useCallback(async (content: string) => {
    const trimmed = content.trim();
    if (!trimmed) return;
    const cur = activeSessionRef.current;
    if (!isStreamingRef.current || !cur) { await sendMessage(trimmed); return; }
    const { effectivePins } = resolveSkillPins(trimmed);
    setSessionQueuePaused(cur.id, false);
    updateSessionQueue(cur.id, (p) => [...p, makeQueuedPrompt(trimmed, effectivePins)]);
  }, [sendMessage, resolveSkillPins, setSessionQueuePaused, updateSessionQueue]);

  const steerMessage = useCallback(async (content: string, explicitPinnedSkills?: string[]) => {
    const trimmed = content.trim();
    if (!trimmed) return;
    const cur = activeSessionRef.current;
    const { cleanedContent, effectivePins } = resolveSkillPins(trimmed, explicitPinnedSkills);
    if (!cur || !isStreamingRef.current) { await sendMessage(trimmed, effectivePins); return; }
    try {
      await apiClient.steerSession(cur.id, { content: cleanedContent, pinned_skills: effectivePins });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        if (isStreamingRef.current && cur) {
          setSessionQueuePaused(cur.id, false);
          updateSessionQueue(cur.id, (p) => [makeQueuedPrompt(trimmed, effectivePins), ...p]);
        } else {
          await sendMessage(trimmed, effectivePins);
        }
        return;
      }
      setStreamError(errMsg(err, "Failed to steer active session"));
    }
  }, [sendMessage, resolveSkillPins, setSessionQueuePaused, updateSessionQueue]);

  const popQueuedItem = useCallback((queueId: string) => {
    const session = activeSessionRef.current;
    const item = session ? (queuedBySessionRef.current[session.id] ?? []).find((q) => q.id === queueId) : undefined;
    if (!session || !item) return null;
    updateSessionQueue(session.id, (p) => p.filter((q) => q.id !== queueId));
    return { session, item };
  }, [updateSessionQueue]);

  const steerQueuedMessage = useCallback(async (queueId: string) => {
    const popped = popQueuedItem(queueId);
    if (popped) await steerMessage(popped.item.content, popped.item.pinnedSkills);
  }, [popQueuedItem, steerMessage]);

  const sendQueuedMessageNow = useCallback(async (queueId: string) => {
    if (isStreamingRef.current) return;
    const popped = popQueuedItem(queueId);
    if (!popped) return;
    setSessionQueuePaused(popped.session.id, false);
    await dispatchTurnForSession(popped.session, popped.item.content, popped.item.pinnedSkills);
  }, [popQueuedItem, setSessionQueuePaused, dispatchTurnForSession]);

  const editQueuedMessage = useCallback((queueId: string) => {
    const popped = popQueuedItem(queueId);
    if (!popped) return;
    if (popped.item.pinnedSkills.length > 0) setPinnedSkills((p) => Array.from(new Set([...p, ...popped.item.pinnedSkills])));
    setComposerDraft(popped.item.content);
    setRewoundDraft({ text: popped.item.content, seq: Date.now() });
  }, [popQueuedItem]);

  const removeQueuedMessage = useCallback((queueId: string) => { void popQueuedItem(queueId); }, [popQueuedItem]);

  const loadOlderMessages = useCallback(async () => {
    const session = activeSessionRef.current;
    const oldest = messagesRef.current.find((m) => !m.id.startsWith("local-"));
    if (!session || loadingOlderRef.current || !snapRef.current.hasMoreMessages || !oldest) return;
    loadingOlderRef.current = true;
    setIsLoadingOlderMessages(true);
    try {
      const page = await apiClient.listMessagesPage(session.id, oldest.id, 20);
      if (activeSessionRef.current?.id !== session.id) return;
      setMessages((prev) => {
        const ids = new Set(prev.map((m) => m.id));
        const older = page.messages.filter((m) => !ids.has(m.id));
        return older.length > 0 ? [...older, ...prev] : prev;
      });
      setHasMoreMessages(page.has_more);
    } catch (err) {
      if (activeSessionRef.current?.id === session.id) setStreamError(errMsg(err, "Failed to load older messages"));
    } finally {
      loadingOlderRef.current = false;
      setIsLoadingOlderMessages(false);
    }
  }, []);

  const stopStream = useCallback(() => {
    if (activeSessionRef.current?.id) setSessionQueuePaused(activeSessionRef.current.id, true);
    manualStopRef.current = true;
    abortRef.current?.abort();
  }, [setSessionQueuePaused]);

  const resumeInterrupt = useCallback(async (decision: ResumeDecision, feedback?: string, answers?: QuestionAnswer[]) => {
    const cur = activeSessionRef.current;
    if (!cur || isStreamingRef.current || !requireConfiguredLLM(false)) return;
    const pending = cur.pending_interrupt;
    if (pending?.kind === "user_question" && (decision === "answer" || decision === "skip")) {
      setMessages((p) => [...p, makeLocalUserMessage(cur.id, formatOptimisticQaSummary(pending.questions ?? [], decision, answers ?? []))]);
    }
    applyActiveSession({ ...cur, status: "running", pending_interrupt: null });
    await runSSEStream(
      `/api/sessions/${encodeURIComponent(cur.id)}/resume`,
      { decision, feedback: feedback ?? null, ...(answers && answers.length > 0 ? { answers } : {}) },
      cur.id,
      cur.workspace_path,
    );
    if (activeSessionRef.current?.id === cur.id && activeSessionRef.current.status === "running" && pending) {
      applyActiveSession(cur);
    }
  }, [requireConfiguredLLM, applyActiveSession, runSSEStream]);

  const refreshDiff = useCallback(async () => {
    const targetPath = snapRef.current.workspacePath;
    if (!targetPath) return;
    const diffData = await apiClient.getWorkspaceDiff(targetPath);
    if (snapRef.current.workspacePath === targetPath) setDiff(diffData);
  }, []);

  const revertFromMessage = useCallback(async (messageId: string) => {
    const session = activeSessionRef.current;
    if (!session || isStreamingRef.current) return;
    setStreamError(null);
    try {
      const res = await apiClient.revertSessionTurn(session.id, messageId);
      if (activeSessionRef.current?.id !== session.id) return;
      applyActiveSession(res.session);
      messagesRef.current = res.messages;
      setMessages(res.messages);
      setHasMoreMessages(res.has_more_messages);
      if (res.rewound_user_prompt) {
        setComposerDraft(res.rewound_user_prompt);
        setRewoundDraft({ text: res.rewound_user_prompt, seq: Date.now() });
      }
      setTreeRevision((n) => n + 1);
      const [artBundle, diffData] = await Promise.all([
        apiClient.listArtifacts(session.id).catch(() => null),
        session.workspace_path ? apiClient.getWorkspaceDiff(session.workspace_path).catch(() => null) : Promise.resolve(null),
      ]);
      if (activeSessionRef.current?.id !== session.id) return;
      if (artBundle) setArtifacts(artBundle);
      if (diffData) setDiff(diffData);
    } catch (err) {
      setStreamError(errMsg(err, "Failed to revert turn"));
      throw err;
    }
  }, [applyActiveSession]);

  const revertDiffFiles = useCallback(async (files?: string[]) => {
    const targetPath = snapRef.current.workspacePath;
    if (!targetPath || isStreamingRef.current) return;
    setStreamError(null);
    try {
      const diffData = await apiClient.revertWorkspaceDiff(targetPath, files);
      if (snapRef.current.workspacePath === targetPath) {
        setDiff(diffData);
        setTreeRevision((n) => n + 1);
      }
      const session = activeSessionRef.current;
      if (session) {
        const artBundle = await apiClient.listArtifacts(session.id).catch(() => null);
        if (artBundle && activeSessionRef.current?.id === session.id) setArtifacts(artBundle);
      }
    } catch (err) {
      setStreamError(errMsg(err, "Failed to revert workspace diff"));
      throw err;
    }
  }, []);

  const jumpToDiffHunk = useCallback(async (path: string, hunkName?: string) => {
    setDiffFocus({ path, hunkName });
    setRightDrawerTab("diff");
    await refreshDiff();
  }, [refreshDiff]);

  const saveArtifactToWorkspace = useCallback(async (kind: ArtifactKind, relativePath: string) => {
    const session = activeSessionRef.current;
    if (!session) throw new Error("No active session");
    const res = await apiClient.saveArtifactToWorkspace(session.id, kind, snapRef.current.workspacePath, relativePath);
    setTreeRevision((n) => n + 1);
    await refreshDiff();
    return res.saved_path;
  }, [refreshDiff]);

  const saveTraceReport = useCallback(async (relativePath: string, content: string): Promise<string> => {
    const wp = snapRef.current.workspacePath;
    if (!wp) throw new Error("No active workspace path");
    const res = await apiClient.saveTraceReport(wp, relativePath, content);
    setTreeRevision((n) => n + 1);
    await refreshDiff();
    return res.saved_path;
  }, [refreshDiff]);

  const openSettings = useCallback(() => setModal("settings", true), [setModal]);
  const closeSettings = useCallback(() => setModal("settings", false), [setModal]);
  const openAddProject = useCallback(() => setModal("addProject", true), [setModal]);
  const closeAddProject = useCallback(() => setModal("addProject", false), [setModal]);
  const openSkills = useCallback(() => setModal("skills", true), [setModal]);
  const closeSkills = useCallback(() => setModal("skills", false), [setModal]);
  const openMemory = useCallback(() => setModal("memory", true), [setModal]);
  const closeMemory = useCallback(() => setModal("memory", false), [setModal]);
  const pinSkill = useCallback((name: string) => {
    const t = name.trim();
    if (t) setPinnedSkills((p) => (p.includes(t) ? p : [...p, t]));
  }, []);
  const unpinSkill = useCallback((name: string) => setPinnedSkills((p) => p.filter((s) => s !== name)), []);
  const clearPinnedSkills = useCallback(() => setPinnedSkills([]), []);
  const updateSettings = useCallback((next: LLMSettings) => { setSettings(saveLLMSettings(next)); setStreamError(null); }, []);
  const clearSettings = useCallback(() => setSettings(clearLLMSettings()), []);
  const dismissStreamError = useCallback(() => setStreamError(null), []);
  const getTrailCamera = useCallback((sessionId: string) => trailCamerasRef.current[sessionId] ?? null, []);
  const saveTrailCamera = useCallback((sessionId: string, camera: TrailCameraState) => {
    trailCamerasRef.current[sessionId] = camera;
  }, []);
  const focusTrailNode = useCallback((nodeId: string) => {
    setWorkspaceView((prev) => (prev === "chat" ? "split" : prev));
    setTrailFocusNode({ nodeId, seq: Date.now() });
  }, []);

  const actions = useMemo<WorkspaceActions>(() => ({
    openSettings, closeSettings, openAddProject, closeAddProject, openSkills, closeSkills, openMemory, closeMemory,
    refreshInstalledSkills, pinSkill, unpinSkill, clearPinnedSkills, updateSettings, clearSettings,
    addProject, selectProject, removeProject, createNewSession, selectSession, removeSession,
    setWorkspacePath, setMode, sendMessage, enqueueMessage, steerMessage,
    steerQueuedMessage, sendQueuedMessageNow, editQueuedMessage, removeQueuedMessage,
    loadOlderMessages, stopStream, resumeInterrupt,
    openRightDrawer: setRightDrawerTab, setWorkspaceView, setActiveArtifactTab,
    jumpToDiffHunk, refreshDiff, revertFromMessage, revertDiffFiles, saveArtifactToWorkspace, saveTraceReport,
    setComposerDraft, dismissStreamError, getTrailCamera, saveTrailCamera, focusTrailNode,
  }), [
    openSettings, closeSettings, openAddProject, closeAddProject, openSkills, closeSkills, openMemory, closeMemory,
    refreshInstalledSkills, pinSkill, unpinSkill, clearPinnedSkills, updateSettings, clearSettings,
    addProject, selectProject, removeProject, createNewSession, selectSession, removeSession,
    setWorkspacePath, setMode, sendMessage, enqueueMessage, steerMessage,
    steerQueuedMessage, sendQueuedMessageNow, editQueuedMessage, removeQueuedMessage,
    loadOlderMessages, stopStream, resumeInterrupt,
    jumpToDiffHunk, refreshDiff, revertFromMessage, revertDiffFiles, saveArtifactToWorkspace, saveTraceReport,
    dismissStreamError, getTrailCamera, saveTrailCamera, focusTrailNode,
  ]);

  const value: WorkspaceContextValue = {
    state: {
      settings, settingsOpen: modals.settings, addProjectOpen: modals.addProject, skillsOpen: modals.skills, memoryOpen: modals.memory,
      installedSkills, pinnedSkills, projects, activeProjectId, sessions, activeSession,
      messages, turnDurationsMs, hasMoreMessages, isLoadingOlderMessages,
      streamingAssistant, isStreaming, mode, workspacePath, workspaceInfo, workspaceError,
      artifacts, diff, diffFocus, workspaceView, rightDrawerTab, activeArtifactTab,
      streamError, treeRevision, composerDraft, rewoundDraft, trailFocusNode,
      queuedMessages: activeSession ? (queuedBySession[activeSession.id] ?? []) : [],
      isQueuePaused: activeSession ? Boolean(queuePausedBySession[activeSession.id]) : false,
    },
    actions,
    meta: { configured: isLLMConfigured(settings) },
  };

  return <WorkspaceContext value={value}>{children}</WorkspaceContext>;
}
