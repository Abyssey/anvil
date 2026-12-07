import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  Badge, Banner, Button, CodeBlock, HStack, IconButton, StackItem,
  Switch, Tab, TabList, Text, TextArea, VStack,
} from "@astryxdesign/core";
import { Heading } from "@astryxdesign/core/Heading";
import { ArrowDownTrayIcon, ArrowLeftIcon, PencilSquareIcon, TrashIcon } from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { ConfirmAlert, ModalFrame, renderCompactIcon } from "@/shared/ui";
import { skillsApi } from "../api";
import { parseDirectSource } from "../skillSourceParser";
import { useSkillsStore } from "../store";
import type { CatalogTab, GitHubDiscoveredSkill, InstalledSkill, RemoteSkillSummary, SkillCatalogPage } from "../types";
import { SkillGitHubPane } from "./SkillGitHubPane";
import { SkillsDiscoverPane, SkillsInstalledList } from "./SkillsTabs";
import { SkillUploadPane } from "./SkillUploadPane";

type MainSkillsTab = "installed" | "github" | "upload" | "discover";
type InstallScope = "global" | "workspace";
type PreviewTarget =
  | { kind: "installed"; skill: InstalledSkill }
  | { kind: "remote"; skill: RemoteSkillSummary }
  | { kind: "github"; skill: GitHubDiscoveredSkill; url: string; source: string };

interface PreviewState {
  title: string; subtitle: string; content: string; files: string[]; target: PreviewTarget;
}

export interface SkillsDialogProps {
  isOpen: boolean;
  workspacePath: string;
  projectId?: string | null;
  onClose: () => void;
}

export function SkillsDialog({ isOpen, workspacePath, projectId, onClose }: SkillsDialogProps) {
  const installedSkills = useSkillsStore((s) => s.installedSkills);
  const refreshInstalledSkills = useSkillsStore((s) => s.refreshInstalledSkills);
  const toggleSkillEnabled = useSkillsStore((s) => s.toggleSkillEnabled);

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
  const [isEditingSkill, setIsEditingSkill] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [isSavingSkill, setIsSavingSkill] = useState(false);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<InstalledSkill | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [togglingName, setTogglingName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const wsPath = workspacePath || undefined;
  const pid = projectId || undefined;

  useEffect(() => {
    setPendingDelete(null);
    if (isOpen) {
      setError(null);
      setNotice(null);
      void refreshInstalledSkills(wsPath, pid);
    } else {
      setPreview(null);
      setIsEditingSkill(false);
    }
  }, [isOpen, wsPath, pid, refreshInstalledSkills]);

  const runDiscover = useCallback(async (fallback: string, fn: () => Promise<void>) => {
    setIsLoadingDiscover(true);
    setError(null);
    try { await fn(); } catch (err) {
      setError(`${formatErrorMessage(err, fallback)} (You can upload skills offline via the Upload tab.)`);
    } finally { setIsLoadingDiscover(false); }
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
    if (target.kind === "github") {
      setError(null);
      setIsEditingSkill(false);
      setPreview({
        title: target.skill.name,
        subtitle: `${target.source} · ${target.skill.path}`,
        content: target.skill.content,
        files: [`${target.skill.file_count} files`],
        target,
      });
      return;
    }
    setIsLoadingPreview(true);
    setError(null);
    setIsEditingSkill(false);
    try {
      const d = target.kind === "installed"
        ? await skillsApi.getInstalledSkillDetail(target.skill.scope, target.skill.name, wsPath, pid)
        : await skillsApi.previewRemoteSkill(target.skill.source, target.skill.skill_id);
      const subtitle = "scope" in d ? `${d.scope} · ${d.source_label}` : `${d.source} (${d.skill_id})`;
      setPreview({ title: d.name, subtitle, content: d.content, files: d.files, target });
      setEditDraft(d.content);
    } catch (err) {
      setError(formatErrorMessage(err, target.kind === "installed" ? "Failed to load skill preview" : "Failed to preview remote skill"));
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const runMutation = async (fallback: string, fn: () => Promise<string>) => {
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      await refreshInstalledSkills(wsPath, pid);
      setNotice(msg);
    } catch (err) {
      setError(formatErrorMessage(err, fallback));
    }
  };

  const handleToggleEnabled = async (name: string, enabled: boolean) => {
    if (!pid || togglingName) return;
    setTogglingName(name);
    setError(null);
    try {
      await toggleSkillEnabled(pid, name, enabled, wsPath);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to update skill state"));
    } finally {
      setTogglingName(null);
    }
  };

  const handleSaveEditedSkill = async () => {
    if (!preview || preview.target.kind !== "installed" || isSavingSkill) return;
    const sk = preview.target.skill;
    setIsSavingSkill(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await skillsApi.updateSkillContent(sk.scope, sk.name, editDraft, wsPath, pid);
      await refreshInstalledSkills(wsPath, pid);
      setPreview({ ...preview, content: updated.content, files: updated.files, target: { kind: "installed", skill: updated } });
      setIsEditingSkill(false);
      setNotice(`Saved changes to "${updated.name}".`);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to save SKILL.md"));
    } finally {
      setIsSavingSkill(false);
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
      if (preview?.title === s.name) setPreview(null);
      return `Removed "${s.name}" from ${s.scope} scope.`;
    });
    setPendingDelete(null);
    setIsDeleting(false);
  };

  const installControl = (s: RemoteSkillSummary) => {
    if (isInstalledInScope(s)) return <Badge label="Installed" variant="success" />;
    const key = `${s.source}:${s.skill_id}`;
    return (
      <IconButton
        label="Install" tooltip={`Install ${s.name}`} variant="primary" size="sm"
        icon={renderCompactIcon(ArrowDownTrayIcon)} isLoading={installingKey === key}
        onClick={() => void handleInstallRemote(s.source, s.skill_id, key)}
      />
    );
  };

  const banners = (<>{error && <Banner status="error" title={error} />}{notice && <Banner status="success" title={notice} />}</>);
  const discoverSkills = searchQuery.trim().length >= 2 ? (searchResults ?? []) : (catalogPage?.skills ?? []);
  const installedTarget = preview?.target.kind === "installed" ? preview.target.skill : null;
  const previewSkill = installedTarget
    ? (installedSkills.find((i) => i.name === installedTarget.name && i.scope === installedTarget.scope) ?? installedTarget)
    : null;

  return (
    <>
      <ModalFrame
        isOpen={isOpen} onClose={onClose} width={740} maxHeight="88dvh" title="Skills" isScrollable
        footer={
          <HStack hAlign="between" vAlign="center" gap={2} width="100%">
            <StackItem size="fill">
              <Text type="supporting" color="secondary">
                Toggle skills per project. Active skills load on-demand or via /skill-name in chat.
              </Text>
            </StackItem>
            <StackItem size="static"><Button label="Done" variant="secondary" onClick={onClose} /></StackItem>
          </HStack>
        }
      >
        {preview ? (
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <Button label="Back to list" variant="ghost" size="sm" icon={renderCompactIcon(ArrowLeftIcon)} onClick={() => { setPreview(null); setIsEditingSkill(false); }} />
              {previewSkill ? (
                <HStack gap={2} vAlign="center">
                  <Switch
                    size="sm" label={previewSkill.enabled === false ? "Disabled" : "Enabled"}
                    value={previewSkill.enabled !== false} isDisabled={!pid || togglingName === previewSkill.name}
                    onChange={(checked) => void handleToggleEnabled(previewSkill.name, checked)}
                  />
                  {(previewSkill.editable || previewSkill.deletable) && !isEditingSkill && (
                    <Button label="Edit" variant="secondary" size="sm" icon={renderCompactIcon(PencilSquareIcon)} onClick={() => { setEditDraft(preview.content); setIsEditingSkill(true); }} />
                  )}
                </HStack>
              ) : preview.target.kind === "remote" ? installControl(preview.target.skill) : preview.target.kind === "github" ? (
                <Button
                  label="Install"
                  variant="primary"
                  size="sm"
                  icon={renderCompactIcon(ArrowDownTrayIcon)}
                  isLoading={installingKey === `gh:${preview.target.skill.skill_id}`}
                  onClick={async () => {
                    if (preview.target.kind !== "github") return;
                    const { url, skill } = preview.target;
                    setInstallingKey(`gh:${skill.skill_id}`);
                    await runMutation("Failed to install skill from GitHub", async () => {
                      const res = await skillsApi.installGitHubSkills({
                        url, skill_ids: [skill.skill_id], scope: targetScope,
                        workspace_path: targetScope === "workspace" ? workspacePath : null, overwrite: true,
                      });
                      const names = res.installed.map((s) => s.name).join(", ");
                      return `Installed "${names}" into ${targetScope} scope.`;
                    });
                    setInstallingKey(null);
                  }}
                />
              ) : null}
            </HStack>
            {banners}
            <VStack gap={0.5}>
              <HStack gap={1.5} vAlign="center" wrap="wrap">
                <Heading level={4}>{preview.title}</Heading>
                <Badge label={`${preview.files.length} ${preview.files.length === 1 ? "file" : "files"}`} variant="neutral" />
              </HStack>
              <Text type="supporting" color="secondary">{preview.subtitle}</Text>
            </VStack>
            {isEditingSkill ? (
              <VStack gap={2} width="100%">
                <TextArea label="SKILL.md content" isLabelHidden rows={14} width="100%" hasSpellCheck={false} value={editDraft} onChange={setEditDraft} />
                <HStack hAlign="end" gap={2}>
                  <Button label="Cancel" variant="ghost" size="sm" onClick={() => { setIsEditingSkill(false); setEditDraft(preview.content); }} />
                  <Button label="Save Changes" variant="primary" size="sm" isLoading={isSavingSkill} onClick={() => void handleSaveEditedSkill()} />
                </HStack>
              </VStack>
            ) : (
              <CodeBlock code={preview.content} language="markdown" title="SKILL.md" width="100%" maxHeight="42dvh" isWrapped hasCopyButton />
            )}
          </VStack>
        ) : (
          <VStack gap={3}>
            <TabList role="tablist" value={mainTab} size="sm" hasDivider onChange={(val) => { setMainTab(val as MainSkillsTab); setError(null); setNotice(null); }}>
              <Tab value="installed" panelId={`${baseId}-installed`} label={`Installed (${installedSkills.length})`} />
              <Tab value="github" panelId={`${baseId}-github`} label="GitHub URL" />
              <Tab value="upload" panelId={`${baseId}-upload`} label="Upload" />
              <Tab value="discover" panelId={`${baseId}-discover`} label="Discover (skills.sh)" />
            </TabList>
            {banners}
            {mainTab === "installed" ? (
              <VStack id={`${baseId}-installed`} role="tabpanel" gap={2} height={320} isScrollable>
                <SkillsInstalledList
                  installedSkills={installedSkills} projectId={pid} togglingName={togglingName} isLoadingPreview={isLoadingPreview}
                  onToggleEnabled={(name, enabled) => void handleToggleEnabled(name, enabled)}
                  onPreview={(skill) => void openPreview({ kind: "installed", skill })}
                  renderActions={(s) => s.deletable ? <IconButton label={`Delete ${s.name}`} tooltip="Delete skill" variant="ghost" size="sm" icon={renderCompactIcon(TrashIcon)} onClick={() => setPendingDelete(s)} /> : null}
                />
              </VStack>
            ) : mainTab === "github" ? (
              <VStack id={`${baseId}-github`} role="tabpanel" gap={3}>
                <SkillGitHubPane
                  workspacePath={workspacePath} targetScope={targetScope} installedInScope={installedKeys[targetScope]}
                  onScopeChange={setTargetScope} onError={setError}
                  onPreviewSkill={(skill, url, source) => void openPreview({ kind: "github", skill, url, source })}
                  onInstalled={async (res) => {
                    await refreshInstalledSkills(wsPath, pid);
                    const count = res.installed.length;
                    setNotice(
                      count === 1
                        ? `Installed "${res.installed[0].name}" from ${res.source} into ${res.installed[0].scope} scope.`
                        : `Installed ${count} skills from ${res.source} into ${targetScope} scope.`,
                    );
                    setMainTab("installed");
                  }}
                />
              </VStack>
            ) : mainTab === "upload" ? (
              <VStack id={`${baseId}-upload`} role="tabpanel" gap={3}>
                <SkillUploadPane
                  workspacePath={workspacePath} targetScope={targetScope} onScopeChange={setTargetScope}
                  onError={setError}
                  onUploaded={async (inst) => {
                    await refreshInstalledSkills(wsPath, pid);
                    setNotice(`Uploaded "${inst.name}" into ${inst.scope} scope.`);
                    setMainTab("installed");
                  }}
                />
              </VStack>
            ) : (
              <VStack id={`${baseId}-discover`} role="tabpanel" gap={3}>
                <SkillsDiscoverPane
                  query={{ workspacePath, catalogTab, targetScope, searchQuery, directSource }}
                  catalog={{ discoverSkills, catalogPage, installingKey, isLoadingDiscover, isLoadingPreview }}
                  actions={{
                    onCatalogTabChange: setCatalogTab,
                    onScopeChange: setTargetScope,
                    onSearchQueryChange: setSearchQuery,
                    onSearchEnter: () => void runSearch(searchQuery),
                    onDirectSourceChange: setDirectSource,
                    onDirectInstall: () => void handleDirectInstall(),
                    onLoadMore: () => catalogPage && void loadCatalog(catalogTab, catalogPage.page + 1, true),
                    onPreviewRemote: (skill) => void openPreview({ kind: "remote", skill }),
                    renderInstallControl: installControl,
                  }}
                />
              </VStack>
            )}
          </VStack>
        )}
      </ModalFrame>
      <ConfirmAlert
        isOpen={pendingDelete !== null} isBusy={isDeleting} title={`Delete skill "${pendingDelete?.name ?? ""}"?`}
        description={pendingDelete ? `This removes "${pendingDelete.name}" from ${pendingDelete.scope} scope.` : ""}
        actionLabel="Delete Skill" onCancel={() => setPendingDelete(null)} onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
