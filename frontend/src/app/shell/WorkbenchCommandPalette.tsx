import { useEffect, useMemo, useRef } from "react";
import {
  Badge,
  CommandPalette,
  CommandPaletteInput,
  HStack,
  StackItem,
  Text,
  VStack,
} from "@astryxdesign/core";
import type { SearchableItem, SearchSource } from "@astryxdesign/core/Typeahead";
import { exportSessionAsMarkdown, useSessionsStore } from "@/features/sessions";
import { useSkillsStore } from "@/features/skills";
import { useProjectsStore, useWorkspaceStore, workspaceApi } from "@/features/workspace";
import { createNewSession, selectSession } from "@/app/orchestration/workbenchActions";
import { useWorkbenchUiStore } from "@/app/workbenchUiStore";

interface PaletteAux {
  group: string;
  subtitle?: string;
  badge?: string;
}

type PaletteItem = SearchableItem<PaletteAux>;

export interface WorkbenchCommandPaletteProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WorkbenchCommandPalette({
  isOpen,
  onOpenChange,
}: WorkbenchCommandPaletteProps) {
  const workspacePath = useWorkspaceStore((s) => s.workspacePath);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const sessions = useSessionsStore((s) => s.sessions);
  const activeSession = useSessionsStore((s) => s.activeSession);
  const messages = useSessionsStore((s) => s.messages);
  const installedSkills = useSkillsStore((s) => s.installedSkills);

  const staticActionsRef = useRef<Map<string, () => void>>(new Map());
  const searchActionsRef = useRef<Map<string, () => void>>(new Map());
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
      searchActionsRef.current.clear();
    }
  }, [isOpen]);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
    searchActionsRef.current.clear();
  }, []);

  const staticItems = useMemo<PaletteItem[]>(() => {
    const ui = useWorkbenchUiStore.getState();
    const map = new Map<string, () => void>();
    const items: PaletteItem[] = [];

    const addAction = (id: string, label: string, subtitle: string, badge: string, run: () => void) => {
      map.set(id, run);
      items.push({ id, label, auxiliaryData: { group: "Quick Actions", subtitle, badge } });
    };

    addAction("action:new-session", "New Session", "Start a fresh conversation in the current project", "Session", () => {
      void createNewSession(activeProjectId ?? undefined);
    });
    if (activeSession && messages.length > 0) {
      addAction("action:export-md", "Export Session as Markdown (.md)", `Download "${activeSession.title}" transcript`, "Export", () => {
        exportSessionAsMarkdown(activeSession, messages);
      });
    }
    addAction("action:skills", "Manage Skills (Installed / GitHub URL / Upload)", "Install, toggle, or edit skills", "Skills", () => {
      ui.openSkills();
    });
    addAction("action:mcp", "Manage MCP Servers", "Add, test, or toggle stdio / HTTP MCP servers", "MCP", () => {
      ui.openMcp();
    });
    addAction("action:settings", "LLM Endpoint Settings", "Configure Endpoint URL, Model ID, and API Key", "Settings", () => {
      ui.openSettings();
    });
    addAction("action:memory", "Project Memory", "Edit per-project persistent memory notes", "Memory", () => {
      ui.openMemory();
    });
    addAction("action:trail", "Open Execution Trail", "Inspect tool timeline and execution graph", "Trail", () => {
      ui.focusTrailNode("");
    });
    addAction("action:diff", "Open Git Diff Drawer", "Inspect working tree changes", "Drawer", () => {
      ui.setRightDrawerTab("diff");
      void useWorkspaceStore.getState().refreshDiff();
    });
    addAction("action:files", "Open Files Drawer", "Browse workspace files", "Drawer", () => {
      ui.setRightDrawerTab("files");
    });

    for (const sk of installedSkills) {
      if (sk.enabled === false) continue;
      const skillId = `skill:${sk.name}`;
      map.set(skillId, () => {
        const uiStore = useWorkbenchUiStore.getState();
        if (uiStore.workspaceView !== "chat") uiStore.setWorkspaceView("chat");
        useSessionsStore.getState().setComposerDraft(`/${sk.name} `);
      });
      items.push({
        id: skillId,
        label: `/${sk.name}`,
        auxiliaryData: {
          group: "Skills",
          subtitle: sk.description || `Insert /${sk.name} skill`,
          badge: "SKILL",
        },
      });
    }

    for (const s of sessions.slice(0, 15)) {
      const sid = `session:${s.id}`;
      map.set(sid, () => void selectSession(s.id));
      items.push({
        id: sid,
        label: s.title,
        auxiliaryData: {
          group: "Sessions",
          subtitle: s.workspace_kind === "worktree" && s.worktree_branch
            ? `worktree: ${s.worktree_branch}`
            : s.workspace_path,
          badge: s.mode.toUpperCase(),
        },
      });
    }

    staticActionsRef.current = map;
    return items;
  }, [activeProjectId, activeSession, installedSkills, messages, sessions]);

  const searchSource = useMemo<SearchSource<PaletteItem>>(() => ({
    cancel() {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    bootstrap() {
      searchActionsRef.current.clear();
      return staticItems;
    },
    async search(query, context) {
      abortRef.current?.abort();
      searchActionsRef.current.clear();
      const q = query.trim();
      const qLow = q.toLowerCase();
      const localMatches = staticItems.filter((item) => {
        const sub = item.auxiliaryData?.subtitle ?? "";
        return item.label.toLowerCase().includes(qLow) || sub.toLowerCase().includes(qLow);
      });
      if (q.length < 2 || !workspacePath) {
        return localMatches;
      }
      context?.update(localMatches);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const res = await workspaceApi.searchWorkspace(workspacePath, q, 35, ctrl.signal);
        if (ctrl.signal.aborted) return localMatches;
        const nextSearchMap = new Map<string, () => void>();
        const wsItems: PaletteItem[] = res.matches.map((m, idx) => {
          const id = m.kind === "file" ? `file:${m.path}` : `code:${m.path}:${m.line ?? idx}`;
          nextSearchMap.set(id, () => {
            useWorkbenchUiStore.getState().setRightDrawerTab("files");
            useWorkspaceStore.getState().setFileFocus({ path: m.path, seq: Date.now() });
          });
          return {
            id,
            label: m.kind === "file" ? m.path : `${m.path}:${m.line ?? ""}`,
            auxiliaryData: {
              group: m.kind === "file" ? "Files" : "Code Matches",
              subtitle: m.kind === "file" ? "Open file preview" : m.text,
              badge: m.kind === "file" ? "File" : `L${m.line ?? ""}`,
            },
          };
        });
        searchActionsRef.current = nextSearchMap;
        return [...localMatches, ...wsItems];
      } catch {
        return localMatches;
      }
    },
  }), [staticItems, workspacePath]);

  return (
    <CommandPalette<PaletteItem>
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      searchSource={searchSource}
      label="Command palette and workspace search"
      width={680}
      maxHeight={500}
      emptySearchText="No matching commands, sessions, files, or code."
      input={
        <CommandPaletteInput
          label="Search sessions, files, code, or commands"
          placeholder="Search sessions, files, code (min 2 chars), or commands..."
        />
      }
      onValueChange={(id) => {
        const action = staticActionsRef.current.get(id) ?? searchActionsRef.current.get(id);
        if (action) {
          onOpenChange(false);
          action();
        }
      }}
      renderItem={(item) => (
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <StackItem size="fill">
            <VStack gap={0.5} width="100%">
              <Text type="label" size="sm" weight="medium" maxLines={1}>
                {item.label}
              </Text>
              {item.auxiliaryData?.subtitle && (
                <Text type="supporting" color="secondary" maxLines={1}>
                  {item.auxiliaryData.subtitle}
                </Text>
              )}
            </VStack>
          </StackItem>
          {item.auxiliaryData?.badge && (
            <StackItem size="static">
              <Badge label={item.auxiliaryData.badge} variant="neutral" />
            </StackItem>
          )}
        </HStack>
      )}
    />
  );
}
