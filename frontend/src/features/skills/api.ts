import { buildQuery, del, enc, fetchJson, postJson } from "@/shared/http";
import type {
  CatalogTab,
  InstalledSkill,
  InstalledSkillDetail,
  RemoteSkillSummary,
  SkillCatalogPage,
  SkillInstallRequest,
  SkillPreview,
  SkillScope,
} from "./types";

export const skillsApi = {
  listInstalledSkills: (workspacePath?: string): Promise<InstalledSkill[]> =>
    fetchJson(
      `/api/skills/installed${workspacePath ? `?workspace_path=${enc(workspacePath)}` : ""}`,
    ),
  getInstalledSkillDetail: (
    scope: SkillScope,
    name: string,
    workspacePath?: string,
  ): Promise<InstalledSkillDetail> =>
    fetchJson(
      `/api/skills/installed/${enc(scope)}/${enc(name)}${
        workspacePath ? `?workspace_path=${enc(workspacePath)}` : ""
      }`,
    ),
  browseSkillsCatalog: (
    tab: CatalogTab = "all-time",
    page = 0,
    workspacePath?: string,
  ): Promise<SkillCatalogPage> =>
    fetchJson(
      `/api/skills/catalog${buildQuery({ tab, page, workspace_path: workspacePath || undefined })}`,
    ),
  searchSkillsCatalog: (
    q: string,
    limit = 20,
    workspacePath?: string,
  ): Promise<RemoteSkillSummary[]> =>
    fetchJson(
      `/api/skills/search${buildQuery({ q, limit, workspace_path: workspacePath || undefined })}`,
    ),
  previewRemoteSkill: (source: string, skillId?: string): Promise<SkillPreview> =>
    fetchJson(`/api/skills/preview${buildQuery({ source, skill_id: skillId || undefined })}`),
  installSkill: (req: SkillInstallRequest): Promise<InstalledSkill> =>
    postJson("/api/skills/install", req),
  deleteSkill: (scope: SkillScope, name: string, workspacePath?: string): Promise<void> =>
    del(
      `/api/skills/${enc(scope)}/${enc(name)}${
        workspacePath ? `?workspace_path=${enc(workspacePath)}` : ""
      }`,
    ),
};
