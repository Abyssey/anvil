import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Badge, Banner, Button, CodeBlock, HStack, IconButton, StackItem, Tab, TabList, Text, VStack } from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowDownTrayIcon, ArrowLeftIcon, BookmarkIcon, TrashIcon } from "@heroicons/react/24/outline";
import { ConfirmAlert, errMsg, ModalFrame, smIcon } from "@/shared/ui";
import { skillsApi } from "../api";
import { parseDirectSource } from "../skillSourceParser";
import { useSkillsStore } from "../store";
import type { CatalogTab, InstalledSkill, RemoteSkillSummary, SkillCatalogPage } from "../types";
import { SkillsDiscoverPane, SkillsInstalledList } from "./SkillsTabs";

type MainSkillsTab = "installed" | "discover";
type InstallScope = "global" | "workspace";
type PreviewTarget = { kind: "installed"; skill: InstalledSkill } | { kind: "remote"; skill: RemoteSkillSummary };

interface PreviewState {
  title: string; subtitle: string; content: string; files: string[]; target: PreviewTarget;
}

export interface SkillsDialogProps { isOpen: boolean; workspacePath: string; onClose: () => void; }

export function SkillsDialog({ isOpen, workspacePath, onClose }: SkillsDialogProps) {
  const installedSkills = useSkillsStore((s) => s.installedSkills);
  const pinnedSkills = useSkillsStore((s) => s.pinnedSkills);
  const pinSkill = useSkillsStore((s) => s.pinSkill);
  const unpinSkill = useSkillsStore((s) => s.unpinSkill);
  const refreshInstalledSkills = useSkillsStore((s) => s.refreshInstalledSkills);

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
  const wsPath = workspacePath || undefined;

  useEffect(() => {
    setPendingDelete(null);
    if (isOpen) { setError(null); setNotice(null); void refreshInstalledSkills(wsPath); }
    else setPreview(null);
  }, [isOpen, wsPath, refreshInstalledSkills]);

  const runDiscover = useCallback(async (fallback: string, fn: () => Promise<void>) => {
    setIsLoadingDiscover(true);
    setError(null);
    try { await fn(); } catch (err) { setError(errMsg(err, fallback)); } finally { setIsLoadingDiscover(false); }
  }, []);

  const loadCatalog = useCallback((tab: CatalogTab, page = 0, append = false) =>
    runDiscover("Failed to load skills.sh catalog", async () => {
      const res = await skillsApi.browseSkillsCatalog(tab, page, wsPath);
      setCatalogPage((prev) => (append && prev?.tab === tab ? { ...res, skills: [...prev.skills, ...res.skills] } : res));
    }), [runDiscover, wsPath]);

  const runSearch = useCallback(async (query: string) => {
    const q = query.trim();
    if (q.length < 2) return setSearchResults(null);
    await runDiscover("Failed to search skills.sh", async () => setSearchResults(await skillsApi.searchSkillsCatalog(q, 20, wsPath)));
  }, [runDiscover, wsPath]);

  useEffect(() => {
    if (!isOpen || mainTab !== "discover") return;
    const q = searchQuery.trim();
    if (q.length >= 2) {
      const timer = window.setTimeout(() => void runSearch(q), 150);
      return () => window.clearTimeout(timer);
    }
    setSearchResults(null);
    void loadCatalog(catalogTab, 0, false);
    return undefined;
  }, [isOpen, mainTab, catalogTab, searchQuery, loadCatalog, runSearch]);

  const installedKeys = useMemo(() => {
    const map: Record<InstallScope, Set<string>> = { global: new Set(), workspace: new Set() };
    for (const s of installedSkills) {
      if (s.scope === "global" || s.scope === "workspace") {
        map[s.scope].add(s.name);
        if (s.origin_skill_id) map[s.scope].add(s.origin_skill_id);
      }
    }
    return map;
  }, [installedSkills]);

  const isInstalledInScope = (s: RemoteSkillSummary) =>
    installedKeys[targetScope].has(s.name) || installedKeys[targetScope].has(s.skill_id);

  const openPreview = async (target: PreviewTarget) => {
    setIsLoadingPreview(true);
    setError(null);
    try {
      const d = target.kind === "installed"
        ? await skillsApi.getInstalledSkillDetail(target.skill.scope, target.skill.name, wsPath)
        : await skillsApi.previewRemoteSkill(target.skill.source, target.skill.skill_id);
      const subtitle = "scope" in d ? `${d.scope} · ${d.source_label}` : `${d.source} (${d.skill_id})`;
      setPreview({ title: d.name, subtitle, content: d.content, files: d.files, target });
    } catch (err) {
      setError(errMsg(err, target.kind === "installed" ? "Failed to load skill preview" : "Failed to preview remote skill"));
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const runMutation = async (fallback: string, fn: () => Promise<string>) => {
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      await refreshInstalledSkills(wsPath);
      setNotice(msg);
    } catch (err) {
      setError(errMsg(err, fallback));
    }
  };

  const handleInstallRemote = async (source: string, skillId?: string, key?: string) => {
    setInstallingKey(key ?? `${source}:${skillId ?? ""}`);
    await runMutation("Failed to install skill", async () => {
      const res = await skillsApi.installSkill({
        source, skill_id: skillId ?? null, scope: targetScope, workspace_path: targetScope === "workspace" ? workspacePath : null,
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
      await skillsApi.deleteSkill(s.scope, s.name, wsPath);
      if (pinnedSkills.includes(s.name)) unpinSkill(s.name);
      if (preview?.title === s.name) setPreview(null);
      return `Removed "${s.name}" from ${s.scope} scope.`;
    });
    setPendingDelete(null);
    setIsDeleting(false);
  };

  const pinButton = (name: string) => {
    const pinned = pinnedSkills.includes(name);
    return (
      <Button
        label={pinned ? "Pinned" : "Pin"} variant={pinned ? "secondary" : "primary"} size="sm"
        icon={smIcon(BookmarkIcon)} onClick={() => { pinSkill(name); onClose(); }}
      />
    );
  };

  const installControl = (s: RemoteSkillSummary) => {
    if (isInstalledInScope(s)) return <Badge label="Installed" variant="success" />;
    const key = `${s.source}:${s.skill_id}`;
    return (
      <IconButton
        label="Install" tooltip={`Install ${s.name}`} variant="primary" size="sm"
        icon={smIcon(ArrowDownTrayIcon)} isLoading={installingKey === key}
        onClick={() => void handleInstallRemote(s.source, s.skill_id, key)}
      />
    );
  };

  const banners = (<>{error && <Banner status="error" title={error} />}{notice && <Banner status="success" title={notice} />}</>);
  const discoverSkills = searchQuery.trim().length >= 2 ? (searchResults ?? []) : (catalogPage?.skills ?? []);

  return (
    <>
      <ModalFrame
        isOpen={isOpen} onClose={onClose} width={720} maxHeight="88dvh" title="Skills" isScrollable
        footer={
          <HStack hAlign="between" vAlign="center" gap={2} width="100%">
            <StackItem size="fill"><Text type="supporting" color="secondary">Tip: Pin a skill or type /skill-name at the start of a message.</Text></StackItem>
            <StackItem size="static"><Button label="Done" variant="secondary" onClick={onClose} /></StackItem>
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
            <TabList role="tablist" value={mainTab} size="sm" hasDivider onChange={(val) => { setMainTab(val as MainSkillsTab); setError(null); setNotice(null); }}>
              <Tab value="installed" panelId={`${baseId}-installed`} label={`Installed (${installedSkills.length})`} />
              <Tab value="discover" panelId={`${baseId}-discover`} label="Discover (skills.sh)" />
            </TabList>
            {banners}
            {mainTab === "installed" ? (
              <VStack id={`${baseId}-installed`} role="tabpanel" gap={2} height={320} isScrollable>
                <SkillsInstalledList
                  installedSkills={installedSkills} pinnedSkills={pinnedSkills} isLoadingPreview={isLoadingPreview}
                  onPreview={(skill) => void openPreview({ kind: "installed", skill })}
                  renderActions={(s) => (
                    <>
                      {pinButton(s.name)}
                      {s.deletable && <Button label="Delete" variant="ghost" size="sm" icon={smIcon(TrashIcon)} onClick={() => setPendingDelete(s)} />}
                    </>
                  )}
                />
              </VStack>
            ) : (
              <VStack id={`${baseId}-discover`} role="tabpanel" gap={3}>
                <SkillsDiscoverPane
                  workspacePath={workspacePath} catalogTab={catalogTab} onCatalogTabChange={setCatalogTab}
                  targetScope={targetScope} onScopeChange={setTargetScope}
                  searchQuery={searchQuery} onSearchQueryChange={setSearchQuery} onSearchEnter={() => void runSearch(searchQuery)}
                  directSource={directSource} onDirectSourceChange={setDirectSource} onDirectInstall={() => void handleDirectInstall()}
                  installingKey={installingKey} discoverSkills={discoverSkills} isLoadingDiscover={isLoadingDiscover}
                  catalogPage={catalogPage} onLoadMore={() => catalogPage && void loadCatalog(catalogTab, catalogPage.page + 1, true)}
                  isLoadingPreview={isLoadingPreview} onPreviewRemote={(skill) => void openPreview({ kind: "remote", skill })} installControl={installControl}
                />
              </VStack>
            )}
          </VStack>
        )}
      </ModalFrame>
      <ConfirmAlert
        isOpen={pendingDelete !== null} isBusy={isDeleting} title={`Delete skill "${pendingDelete?.name ?? ""}"?`}
        description={pendingDelete ? `This removes "${pendingDelete.name}" from ${pendingDelete.scope} scope. You can reinstall it later from skills.sh.` : ""}
        actionLabel="Delete Skill" onCancel={() => setPendingDelete(null)} onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
