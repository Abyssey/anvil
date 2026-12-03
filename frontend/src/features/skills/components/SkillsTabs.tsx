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
  Text,
  TextInput,
  VStack,
  type BadgeVariant,
} from "@astryxdesign/core";
import { ArrowDownTrayIcon, EyeIcon, MagnifyingGlassIcon, SparklesIcon } from "@heroicons/react/24/outline";
import { type ReactNode } from "react";
import { smIcon } from "@/shared/ui";
import type { CatalogTab, InstalledSkill, RemoteSkillSummary, SkillCatalogPage, SkillScope } from "../types";

export const SCOPE_VARIANTS: Record<SkillScope, BadgeVariant> = { workspace: "success", global: "info", bundled: "neutral" };
const fmtInstalls = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function SkillListCard({
  name, badges, subtext, isLoadingPreview, onPreview, extraActions,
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
        <HStack gap={1} vAlign="center">
          <ButtonCardPreview isLoading={isLoadingPreview} onClick={onPreview} />
          {extraActions}
        </HStack>
      </HStack>
      {subtext && <Text type="supporting" color="secondary">{subtext}</Text>}
    </VStack>
  );
}

function ButtonCardPreview({ isLoading, onClick }: { isLoading: boolean; onClick: () => void }) {
  return <Button label="Preview" variant="ghost" size="sm" icon={smIcon(EyeIcon)} isLoading={isLoading} onClick={onClick} />;
}

export function SkillsInstalledList({
  installedSkills, pinnedSkills, isLoadingPreview, onPreview, renderActions,
}: {
  installedSkills: InstalledSkill[];
  pinnedSkills: string[];
  isLoadingPreview: boolean;
  onPreview: (s: InstalledSkill) => void;
  renderActions: (s: InstalledSkill) => ReactNode;
}) {
  if (installedSkills.length === 0) {
    return (
      <EmptyState
        isCompact
        icon={<Icon icon={SparklesIcon} size="md" color="secondary" />}
        title="No skills installed"
        description="Switch to Discover to browse or install skills from skills.sh."
      />
    );
  }
  return (
    <>
      {installedSkills.map((s) => (
        <Card key={`${s.scope}:${s.name}`} padding={3}>
          <SkillListCard
            name={s.name}
            badges={[[s.scope, SCOPE_VARIANTS[s.scope]], !s.deletable && ["Protected", "neutral"], pinnedSkills.includes(s.name) && ["Pinned", "purple"]]}
            subtext={s.description}
            isLoadingPreview={isLoadingPreview}
            onPreview={() => onPreview(s)}
            extraActions={renderActions(s)}
          />
        </Card>
      ))}
    </>
  );
}

export function SkillsDiscoverPane({
  workspacePath, catalogTab, onCatalogTabChange, targetScope, onScopeChange,
  searchQuery, onSearchQueryChange, onSearchEnter, directSource, onDirectSourceChange,
  onDirectInstall, installingKey, discoverSkills, isLoadingDiscover, catalogPage,
  onLoadMore, isLoadingPreview, onPreviewRemote, installControl,
}: {
  workspacePath: string;
  catalogTab: CatalogTab;
  onCatalogTabChange: (t: CatalogTab) => void;
  targetScope: "global" | "workspace";
  onScopeChange: (s: "global" | "workspace") => void;
  searchQuery: string;
  onSearchQueryChange: (v: string) => void;
  onSearchEnter: () => void;
  directSource: string;
  onDirectSourceChange: (v: string) => void;
  onDirectInstall: () => void;
  installingKey: string | null;
  discoverSkills: RemoteSkillSummary[];
  isLoadingDiscover: boolean;
  catalogPage: SkillCatalogPage | null;
  onLoadMore: () => void;
  isLoadingPreview: boolean;
  onPreviewRemote: (s: RemoteSkillSummary) => void;
  installControl: (s: RemoteSkillSummary) => ReactNode;
}) {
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
        placeholder="Search skills.sh (min 2 characters)..." startIcon={smIcon(MagnifyingGlassIcon)}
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
            icon={smIcon(ArrowDownTrayIcon)} isLoading={installingKey === "direct-install"}
            isDisabled={!directSource.trim()} onClick={onDirectInstall}
          />
        </StackItem>
      </HStack>
      <VStack gap={2} height={240} isScrollable>
        {isLoadingDiscover && discoverSkills.length === 0 ? (
          <Text type="supporting" color="secondary">Loading skills from skills.sh...</Text>
        ) : discoverSkills.length === 0 ? (
          <EmptyState isCompact title="No matching skills" description="Try another query or install directly via owner/repo above." />
        ) : (
          discoverSkills.map((s) => (
            <Card key={s.id || `${s.source}:${s.skill_id}`} padding={3}>
              <SkillListCard
                name={s.name}
                badges={[s.is_official && ["Official", "info"], [`${fmtInstalls(s.installs)} installs`, "neutral"]]}
                subtext={s.source} isLoadingPreview={isLoadingPreview}
                onPreview={() => onPreviewRemote(s)} extraActions={installControl(s)}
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
