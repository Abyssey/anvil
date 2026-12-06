import {
  Badge,
  Button,
  Card,
  EmptyState,
  HStack,
  Icon,
  IconButton,
  SegmentedControl,
  SegmentedControlItem,
  StackItem,
  Switch,
  Text,
  TextInput,
  VStack,
  type BadgeVariant,
} from "@astryxdesign/core";
import { ArrowDownTrayIcon, EyeIcon, MagnifyingGlassIcon, SparklesIcon } from "@heroicons/react/24/outline";
import { type ReactNode } from "react";
import { renderCompactIcon } from "@/shared/ui";
import type { CatalogTab, InstalledSkill, RemoteSkillSummary, SkillCatalogPage, SkillScope } from "../types";

const SCOPE_VARIANTS: Record<SkillScope, BadgeVariant> = {
  workspace: "success",
  global: "info",
  bundled: "neutral",
};
const fmtInstalls = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function SkillListCard({
  name,
  badges,
  subtext,
  isLoadingPreview,
  onPreview,
  extraActions,
}: {
  name: string;
  badges: ReadonlyArray<readonly [string, BadgeVariant] | false>;
  subtext?: string;
  isLoadingPreview: boolean;
  onPreview: () => void;
  extraActions: ReactNode;
}) {
  return (
    <VStack gap={1.5}>
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
        <HStack gap={1.5} vAlign="center" wrap="wrap">
          <Text type="label" weight="semibold">{name}</Text>
          {badges.map((b) => b && <Badge key={b[0]} label={b[0]} variant={b[1]} />)}
        </HStack>
        <HStack gap={1.5} vAlign="center">
          <Button label="Preview" variant="ghost" size="sm" icon={renderCompactIcon(EyeIcon)} isLoading={isLoadingPreview} onClick={onPreview} />
          {extraActions}
        </HStack>
      </HStack>
      {subtext && <Text type="supporting" color="secondary">{subtext}</Text>}
    </VStack>
  );
}

export function SkillsInstalledList({
  installedSkills,
  projectId,
  togglingName,
  isLoadingPreview,
  onToggleEnabled,
  onPreview,
  renderActions,
}: {
  installedSkills: InstalledSkill[];
  projectId?: string | null;
  togglingName: string | null;
  isLoadingPreview: boolean;
  onToggleEnabled: (name: string, enabled: boolean) => void;
  onPreview: (s: InstalledSkill) => void;
  renderActions: (s: InstalledSkill) => ReactNode;
}) {
  if (installedSkills.length === 0) {
    return (
      <EmptyState
        isCompact
        icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
        title="No skills installed"
        description="Use Upload for offline .zip/.md packages or Discover to install from skills.sh."
      />
    );
  }
  return (
    <>
      {installedSkills.map((s) => (
        <Card key={`${s.scope}:${s.name}`} padding={3}>
          <SkillListCard
            name={s.name}
            badges={[
              [s.scope, SCOPE_VARIANTS[s.scope]],
              !s.deletable && ["Protected", "neutral"],
              s.enabled === false && ["Disabled", "neutral"],
            ]}
            subtext={s.description}
            isLoadingPreview={isLoadingPreview}
            onPreview={() => onPreview(s)}
            extraActions={
              <>
                <Switch
                  size="sm"
                  label={`Enable ${s.name}`}
                  isLabelHidden
                  value={s.enabled !== false}
                  isLoading={togglingName === s.name}
                  isDisabled={!projectId}
                  onChange={(checked) => onToggleEnabled(s.name, checked)}
                />
                {renderActions(s)}
              </>
            }
          />
        </Card>
      ))}
    </>
  );
}

export interface SkillsDiscoverQueryState {
  workspacePath: string;
  catalogTab: CatalogTab;
  targetScope: "global" | "workspace";
  searchQuery: string;
  directSource: string;
}

export interface SkillsDiscoverCatalogState {
  discoverSkills: RemoteSkillSummary[];
  catalogPage: SkillCatalogPage | null;
  installingKey: string | null;
  isLoadingDiscover: boolean;
  isLoadingPreview: boolean;
}

export interface SkillsDiscoverActions {
  onCatalogTabChange: (tab: CatalogTab) => void;
  onScopeChange: (scope: "global" | "workspace") => void;
  onSearchQueryChange: (value: string) => void;
  onSearchEnter: () => void;
  onDirectSourceChange: (value: string) => void;
  onDirectInstall: () => void;
  onLoadMore: () => void;
  onPreviewRemote: (skill: RemoteSkillSummary) => void;
  renderInstallControl: (skill: RemoteSkillSummary) => ReactNode;
}

export function SkillsDiscoverPane({
  query,
  catalog,
  actions,
}: {
  query: SkillsDiscoverQueryState;
  catalog: SkillsDiscoverCatalogState;
  actions: SkillsDiscoverActions;
}) {
  const { workspacePath, catalogTab, targetScope, searchQuery, directSource } = query;
  const { discoverSkills, catalogPage, installingKey, isLoadingDiscover, isLoadingPreview } = catalog;
  const {
    onCatalogTabChange, onScopeChange, onSearchQueryChange, onSearchEnter,
    onDirectSourceChange, onDirectInstall, onLoadMore, onPreviewRemote, renderInstallControl,
  } = actions;
  return (
    <>
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
        <SegmentedControl label="Catalog leaderboard" size="sm" value={catalogTab} onChange={(v) => onCatalogTabChange(v as CatalogTab)}>
          <SegmentedControlItem value="all-time" label="All-Time" />
          <SegmentedControlItem value="trending" label="Trending" />
          <SegmentedControlItem value="hot" label="Hot" />
        </SegmentedControl>
        <SegmentedControl label="Install scope" size="sm" value={targetScope} onChange={(v) => onScopeChange(v as "global" | "workspace")}>
          <SegmentedControlItem value="global" label="Global" />
          <SegmentedControlItem value="workspace" label="This Project" isDisabled={!workspacePath} />
        </SegmentedControl>
      </HStack>
      <TextInput
        type="search" label="Search skills.sh" isLabelHidden width="100%" hasClear
        value={searchQuery} onChange={onSearchQueryChange} onEnter={onSearchEnter}
        placeholder="Search skills.sh (min 2 characters)..." startIcon={renderCompactIcon(MagnifyingGlassIcon)}
      />
      <HStack gap={2} vAlign="end" width="100%">
        <StackItem size="fill">
          <TextInput
            label="Direct GitHub install" width="100%" value={directSource}
            onChange={onDirectSourceChange} onEnter={onDirectInstall} placeholder="owner/repo or owner/repo@skill-id"
          />
        </StackItem>
        <StackItem size="static">
          <IconButton
            label="Install" tooltip="Install from GitHub" variant="secondary" size="md"
            icon={renderCompactIcon(ArrowDownTrayIcon)} isLoading={installingKey === "direct-install"}
            isDisabled={!directSource.trim()} onClick={onDirectInstall}
          />
        </StackItem>
      </HStack>
      <VStack gap={2} height={240} isScrollable>
        {isLoadingDiscover && discoverSkills.length === 0 ? (
          <Text type="supporting" color="secondary">Loading skills from skills.sh...</Text>
        ) : discoverSkills.length === 0 ? (
          <EmptyState isCompact title="No matching skills" description="Try another query, direct owner/repo install above, or the Upload tab for offline files." />
        ) : (
          discoverSkills.map((s) => (
            <Card key={s.id || `${s.source}:${s.skill_id}`} padding={3}>
              <SkillListCard
                name={s.name}
                badges={[s.is_official && ["Official", "info"], [`${fmtInstalls(s.installs)} installs`, "neutral"]]}
                subtext={s.source} isLoadingPreview={isLoadingPreview}
                onPreview={() => onPreviewRemote(s)} extraActions={renderInstallControl(s)}
              />
            </Card>
          ))
        )}
        {searchQuery.trim().length < 2 && catalogPage?.has_more && (
          <HStack hAlign="center" paddingBlock={1}>
            <Button label="Load More" variant="ghost" size="sm" isLoading={isLoadingDiscover} onClick={onLoadMore} />
          </HStack>
        )}
      </VStack>
    </>
  );
}
