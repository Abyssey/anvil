import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import {
  Badge, Banner, Button, Card, CodeBlock, EmptyState, HStack, Icon, IconButton,
  SegmentedControl, SegmentedControlItem, StackItem, Tab, TabList, Text, TextInput, VStack,
  type BadgeVariant,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import {
  ArrowDownTrayIcon, ArrowLeftIcon, BookmarkIcon, EyeIcon,
  MagnifyingGlassIcon, SparklesIcon, TrashIcon,
} from "@heroicons/react/24/outline";
import { apiClient } from "../../api/client";
import type {
  CatalogTab, InstalledSkill, RemoteSkillSummary, SkillCatalogPage, SkillScope,
} from "../../api/types";
import { useWorkspace } from "../../state/workspaceContext";
import { ConfirmAlert, errMsg, ModalFrame, smIcon } from "../workspace/AppErrorBoundary";

type MainSkillsTab = "installed" | "discover";
type InstallScope = "global" | "workspace";
type PreviewTarget =
  | { kind: "installed"; skill: InstalledSkill }
  | { kind: "remote"; skill: RemoteSkillSummary };

interface PreviewState {
  title: string; subtitle: string; content: string; files: string[]; target: PreviewTarget;
}
const SCOPE_VARIANTS: Record<SkillScope, BadgeVariant> = {
  workspace: "success", global: "info", bundled: "neutral",
};
const fmtInstalls = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function parseDirectSource(raw: string): { source: string; skillId?: string } {
  const t = raw.trim();
  if (!t) return { source: "" };
  if (/^https?:\/\//.test(t)) {
    try {
      const u = new URL(t);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const p = u.pathname.split("/").filter(Boolean);
      if (p.length >= 2) {
        const source = `${p[0]}/${p[1].replace(/\.git$/, "")}`;
        if (host === "github.com") {
          if (p.length >= 5 && (p[2] === "tree" || p[2] === "blob")) {
            const leaf = p[p.length - 1];
            const isMd = leaf.toLowerCase() === "skill.md";
            return { source, skillId: isMd ? (p.length >= 6 ? p[p.length - 2] : undefined) : leaf };
          }
          return { source };
        }
        if (host === "skills.sh" && p.length >= 3) return { source, skillId: p[p.length - 1] };
      }
    } catch { return { source: t }; }
  }
  const at = t.indexOf("@");
  if (at > 0) return { source: t.slice(0, at).trim(), skillId: t.slice(at + 1).trim() || undefined };
  const s = t.split("/").filter(Boolean);
  return s.length === 3 && !t.startsWith(".") && !t.startsWith("/")
    ? { source: `${s[0]}/${s[1]}`, skillId: s[2] }
    : { source: t };
}

export function SkillsDialog() {
  const { state, actions } = useWorkspace();
  const baseId = useId();
  const [mainTab, setMainTab] = useState<MainSkillsTab>("installed");
  const [catalogTab, setCatalogTab] = useState<CatalogTab>("all-time");
  const [targetScope, setTargetScope] = useState<InstallScope>("global");
  const [searchQuery, setSearchQuery] = useState("");
  const [directSource, setDirectSource] = useState("");
  const [catalogPage, setCatalogPage] = useState<SkillCatalogPage | null>(null);
  const [searchResults, setSearchResults] = useState<RemoteSkillSummary[] | null>(null);
  const [isLoadingDiscover, setIsLoadingDiscover] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<InstalledSkill | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { refreshInstalledSkills } = actions;
  const wsPath = state.workspacePath || undefined;
  useEffect(() => {
    setPendingDelete(null);
    if (state.skillsOpen) { setError(null); setNotice(null); void refreshInstalledSkills(); }
    else setPreview(null);
  }, [state.skillsOpen, refreshInstalledSkills]);
  const runDiscover = useCallback(async (fallback: string, fn: () => Promise<void>) => {
    setIsLoadingDiscover(true);
    setError(null);
    try { await fn(); }
    catch (err) { setError(errMsg(err, fallback)); }
    finally { setIsLoadingDiscover(false); }
  }, []);
  const loadCatalog = useCallback((tab: CatalogTab, page = 0, append = false) =>
    runDiscover("Failed to load skills.sh catalog", async () => {
      const res = await apiClient.browseSkillsCatalog(tab, page, wsPath);
      setCatalogPage((prev) =>
        append && prev?.tab === tab ? { ...res, skills: [...prev.skills, ...res.skills] } : res,
      );
    }), [runDiscover, wsPath]);
  const runSearch = useCallback(async (query: string) => {
    const q = query.trim();
    if (q.length < 2) return setSearchResults(null);
    await runDiscover("Failed to search skills.sh", async () => {
      setSearchResults(await apiClient.searchSkillsCatalog(q, 20, wsPath));
    });
  }, [runDiscover, wsPath]);
  useEffect(() => {
    if (!state.skillsOpen || mainTab !== "discover") return;
    const q = searchQuery.trim();
    if (q.length >= 2) {
      const timer = window.setTimeout(() => void runSearch(q), 150);
      return () => window.clearTimeout(timer);
    }
    setSearchResults(null);
    void loadCatalog(catalogTab, 0, false);
    return undefined;
  }, [state.skillsOpen, mainTab, catalogTab, searchQuery, loadCatalog, runSearch]);
  const installedKeys = useMemo(() => {
    const map: Record<InstallScope, Set<string>> = { global: new Set(), workspace: new Set() };
    for (const s of state.installedSkills) {
      if (s.scope === "global" || s.scope === "workspace") {
        map[s.scope].add(s.name);
        if (s.origin_skill_id) map[s.scope].add(s.origin_skill_id);
      }
    }
    return map;
  }, [state.installedSkills]);
  const isInstalledInScope = (s: RemoteSkillSummary) =>
    installedKeys[targetScope].has(s.name) || installedKeys[targetScope].has(s.skill_id);
  const openPreview = async (target: PreviewTarget) => {
    setIsLoadingPreview(true);
    setError(null);
    try {
      const d = target.kind === "installed"
        ? await apiClient.getInstalledSkillDetail(target.skill.scope, target.skill.name, wsPath)
        : await apiClient.previewRemoteSkill(target.skill.source, target.skill.skill_id);
      const subtitle = "scope" in d ? `${d.scope} · ${d.source_label}` : `${d.source} (${d.skill_id})`;
      setPreview({ title: d.name, subtitle, content: d.content, files: d.files, target });
    } catch (err) {
      const msg = target.kind === "installed" ? "Failed to load skill preview" : "Failed to preview remote skill";
      setError(errMsg(err, msg));
    } finally {
      setIsLoadingPreview(false);
    }
  };
  const runMutation = async (fallback: string, fn: () => Promise<string>) => {
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      await actions.refreshInstalledSkills();
      setNotice(msg);
    } catch (err) {
      setError(errMsg(err, fallback));
    }
  };
  const handleInstallRemote = async (source: string, skillId?: string, key?: string) => {
    setInstallingKey(key ?? `${source}:${skillId ?? ""}`);
    await runMutation("Failed to install skill", async () => {
      const res = await apiClient.installSkill({
        source, skill_id: skillId ?? null, scope: targetScope,
        workspace_path: targetScope === "workspace" ? state.workspacePath : null,
      });
      return `Installed "${res.name}" into ${res.scope} scope.`;
    });
    setInstallingKey(null);
  };
  const handleDirectInstall = async () => {
    const parsed = parseDirectSource(directSource);
    if (!parsed.source) return;
    await handleInstallRemote(parsed.source, parsed.skillId, "direct-install");
    setDirectSource("");
  };
  const handleConfirmDelete = async () => {
    if (!pendingDelete || isDeleting) return;
    const s = pendingDelete;
    setIsDeleting(true);
    await runMutation("Failed to delete skill", async () => {
      await apiClient.deleteSkill(s.scope, s.name, wsPath);
      if (state.pinnedSkills.includes(s.name)) actions.unpinSkill(s.name);
      if (preview?.title === s.name) setPreview(null);
      return `Removed "${s.name}" from ${s.scope} scope.`;
    });
    setPendingDelete(null);
    setIsDeleting(false);
  };
  const pinButton = (name: string) => {
    const pinned = state.pinnedSkills.includes(name);
    return (
      <Button label={pinned ? "Pinned" : "Pin"} variant={pinned ? "secondary" : "primary"} size="sm"
        icon={smIcon(BookmarkIcon)} onClick={() => { actions.pinSkill(name); actions.closeSkills(); }} />
    );
  };
  const installControl = (s: RemoteSkillSummary) => {
    if (isInstalledInScope(s)) return <Badge label="Installed" variant="success" />;
    const key = `${s.source}:${s.skill_id}`;
    return (
      <IconButton label="Install" tooltip={`Install ${s.name}`} variant="primary" size="sm"
        icon={smIcon(ArrowDownTrayIcon)} isLoading={installingKey === key}
        onClick={() => void handleInstallRemote(s.source, s.skill_id, key)} />
    );
  };
  const renderSkillCard = (
    cardKey: string, name: string, badges: ReadonlyArray<readonly [string, BadgeVariant] | false>,
    subtext: string | undefined, target: PreviewTarget, extraActions: ReactNode,
  ) => (
    <Card key={cardKey} padding={3}>
      <VStack gap={1.5}>
        <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <Text type="label" weight="semibold">{name}</Text>
            {badges.map((b) => b && <Badge key={b[0]} label={b[0]} variant={b[1]} />)}
          </HStack>
          <HStack gap={1} vAlign="center">
            <Button label="Preview" variant="ghost" size="sm" icon={smIcon(EyeIcon)} isLoading={isLoadingPreview}
              onClick={() => void openPreview(target)} />
            {extraActions}
          </HStack>
        </HStack>
        {subtext && <Text type="supporting" color="secondary">{subtext}</Text>}
      </VStack>
    </Card>
  );
  const banners = (
    <>
      {error && <Banner status="error" title={error} />}
      {notice && <Banner status="success" title={notice} />}
    </>
  );
  const discoverSkills = searchQuery.trim().length >= 2 ? (searchResults ?? []) : (catalogPage?.skills ?? []);
  return (
    <>
      <ModalFrame
        isOpen={state.skillsOpen} onClose={actions.closeSkills}
        width={720} maxHeight="88dvh" title="Skills" isScrollable
        footer={
          <HStack hAlign="between" vAlign="center" gap={2} width="100%">
            <StackItem size="fill">
              <Text type="supporting" color="secondary">
                Tip: Pin a skill or type /skill-name at the start of a message.
              </Text>
            </StackItem>
            <StackItem size="static"><Button label="Done" variant="secondary" onClick={actions.closeSkills} /></StackItem>
          </HStack>
        }
      >
        {preview ? (
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <Button label="Back to list" variant="ghost" size="sm" icon={smIcon(ArrowLeftIcon)} onClick={() => setPreview(null)} />
              {preview.target.kind === "installed" ? pinButton(preview.target.skill.name) : installControl(preview.target.skill)}
            </HStack>
            {banners}
            <VStack gap={0.5}>
              <HStack gap={1.5} vAlign="center" wrap="wrap">
                <Heading level={4}>{preview.title}</Heading>
                <Badge label={`${preview.files.length} ${preview.files.length === 1 ? "file" : "files"}`} variant="neutral" />
              </HStack>
              <Text type="supporting" color="secondary">{preview.subtitle}</Text>
            </VStack>
            <CodeBlock code={preview.content} language="markdown" title="SKILL.md" width="100%" maxHeight="42dvh" isWrapped hasCopyButton />
          </VStack>
        ) : (
          <VStack gap={3}>
            <TabList role="tablist" value={mainTab} size="sm" hasDivider
              onChange={(val) => { setMainTab(val as MainSkillsTab); setError(null); setNotice(null); }}>
              <Tab value="installed" panelId={`${baseId}-installed`} label={`Installed (${state.installedSkills.length})`} />
              <Tab value="discover" panelId={`${baseId}-discover`} label="Discover (skills.sh)" />
            </TabList>
            {banners}
            {mainTab === "installed" ? (
              <VStack id={`${baseId}-installed`} role="tabpanel" gap={2} height={320} isScrollable>
                {state.installedSkills.length === 0 ? (
                  <EmptyState
                    isCompact icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
                    title="No skills installed"
                    description="Switch to Discover to browse or install skills from skills.sh." />
                ) : (
                  state.installedSkills.map((s) =>
                    renderSkillCard(
                      `${s.scope}:${s.name}`, s.name,
                      [
                        [s.scope, SCOPE_VARIANTS[s.scope]],
                        !s.deletable && ["Protected", "neutral"],
                        state.pinnedSkills.includes(s.name) && ["Pinned", "purple"],
                      ],
                      s.description, { kind: "installed", skill: s },
                      <>{pinButton(s.name)}{s.deletable && <Button label="Delete" variant="ghost" size="sm" icon={smIcon(TrashIcon)} onClick={() => setPendingDelete(s)} />}</>,
                    ),
                  )
                )}
              </VStack>
            ) : (
              <VStack id={`${baseId}-discover`} role="tabpanel" gap={3}>
                <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                  <SegmentedControl label="Catalog leaderboard" size="sm" value={catalogTab} onChange={(v) => setCatalogTab(v as CatalogTab)}>
                    <SegmentedControlItem value="all-time" label="All-Time" />
                    <SegmentedControlItem value="trending" label="Trending" />
                    <SegmentedControlItem value="hot" label="Hot" />
                  </SegmentedControl>
                  <SegmentedControl label="Install scope" size="sm" value={targetScope} onChange={(v) => setTargetScope(v as InstallScope)}>
                    <SegmentedControlItem value="global" label="Global" />
                    <SegmentedControlItem value="workspace" label="This Project" isDisabled={!state.workspacePath} />
                  </SegmentedControl>
                </HStack>
                <TextInput type="search" label="Search skills.sh" isLabelHidden width="100%" hasClear
                  value={searchQuery} onChange={setSearchQuery} onEnter={() => void runSearch(searchQuery)}
                  placeholder="Search skills.sh (min 2 characters)..." startIcon={smIcon(MagnifyingGlassIcon)} />
                <HStack gap={2} vAlign="end" width="100%">
                  <StackItem size="fill">
                    <TextInput label="Direct GitHub install" width="100%" value={directSource}
                      onChange={setDirectSource} onEnter={() => void handleDirectInstall()}
                      placeholder="owner/repo or owner/repo@skill-id" />
                  </StackItem>
                  <StackItem size="static">
                    <IconButton label="Install" tooltip="Install from GitHub" variant="secondary" size="md"
                      icon={smIcon(ArrowDownTrayIcon)} isLoading={installingKey === "direct-install"}
                      isDisabled={!directSource.trim()} onClick={() => void handleDirectInstall()} />
                  </StackItem>
                </HStack>
                <VStack gap={2} height={240} isScrollable>
                  {isLoadingDiscover && discoverSkills.length === 0 ? (
                    <Text type="supporting" color="secondary">Loading skills from skills.sh...</Text>
                  ) : discoverSkills.length === 0 ? (
                    <EmptyState isCompact title="No matching skills"
                      description="Try another query or install directly via owner/repo above." />
                  ) : (
                    discoverSkills.map((s) =>
                      renderSkillCard(
                        s.id || `${s.source}:${s.skill_id}`, s.name,
                        [s.is_official && ["Official", "info"], [`${fmtInstalls(s.installs)} installs`, "neutral"]],
                        s.source, { kind: "remote", skill: s }, installControl(s),
                      ),
                    )
                  )}
                  {searchQuery.trim().length < 2 && catalogPage?.has_more && (
                    <HStack hAlign="center" paddingBlock={1}>
                      <Button label="Load More" variant="ghost" size="sm" isLoading={isLoadingDiscover}
                        onClick={() => void loadCatalog(catalogTab, catalogPage.page + 1, true)} />
                    </HStack>
                  )}
                </VStack>
              </VStack>
            )}
          </VStack>
        )}
      </ModalFrame>
      <ConfirmAlert
        isOpen={pendingDelete !== null} isBusy={isDeleting}
        title={`Delete skill "${pendingDelete?.name ?? ""}"?`}
        description={
          pendingDelete
            ? `This removes "${pendingDelete.name}" from ${pendingDelete.scope} scope. You can reinstall it later from skills.sh.`
            : ""
        }
        actionLabel="Delete Skill"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
