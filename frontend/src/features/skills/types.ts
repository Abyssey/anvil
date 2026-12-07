export type SkillScope = "bundled" | "global" | "workspace";
export type CatalogTab = "all-time" | "trending" | "hot";

export interface InstalledSkill {
  name: string;
  description: string;
  scope: SkillScope;
  source_label: string;
  path: string;
  deletable: boolean;
  editable?: boolean;
  enabled?: boolean;
  license?: string | null;
  compatibility?: string | null;
  origin_source?: string | null;
  origin_skill_id?: string | null;
  origin_url?: string | null;
  installed_at?: string | null;
}

export interface SkillStateResponse {
  project_id: string;
  disabled_skills: string[];
}

export interface InstalledSkillDetail extends InstalledSkill {
  content: string;
  files: string[];
}

export interface RemoteSkillSummary {
  id: string;
  source: string;
  skill_id: string;
  name: string;
  installs: number;
  is_official: boolean;
  weekly_installs: number[];
  installs_yesterday?: number | null;
  change?: number | null;
}

export interface SkillCatalogPage {
  tab: CatalogTab;
  page: number;
  total: number;
  has_more: boolean;
  skills: RemoteSkillSummary[];
}

export interface SkillPreview {
  source: string;
  skill_id: string;
  name: string;
  description: string;
  content: string;
  license?: string | null;
  compatibility?: string | null;
  files: string[];
}

export interface SkillInstallRequest {
  source: string;
  skill_id?: string | null;
  scope: "global" | "workspace";
  workspace_path?: string | null;
}

export interface GitHubDiscoveredSkill {
  skill_id: string;
  name: string;
  description: string;
  path: string;
  license?: string | null;
  compatibility?: string | null;
  file_count: number;
  content: string;
}

export interface GitHubInspectResponse {
  source: string;
  ref?: string | null;
  subpath?: string | null;
  repo_url: string;
  skills: GitHubDiscoveredSkill[];
}

export interface GitHubBatchInstallRequest {
  url: string;
  skill_ids?: string[] | null;
  scope: "global" | "workspace";
  workspace_path?: string | null;
  overwrite?: boolean;
}

export interface GitHubBatchInstallResponse {
  source: string;
  ref?: string | null;
  installed: InstalledSkill[];
}
