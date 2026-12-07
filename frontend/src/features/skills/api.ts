import { buildQuery, del, enc, fetchJson, postFormData, postJson, sendJson } from "@/shared/http";
import type {
  CatalogTab,
  GitHubBatchInstallRequest,
  GitHubBatchInstallResponse,
  GitHubInspectResponse,
  InstalledSkill,
  InstalledSkillDetail,
  RemoteSkillSummary,
  SkillCatalogPage,
  SkillInstallRequest,
  SkillPreview,
  SkillScope,
  SkillStateResponse,
} from "./types";

export const skillsApi = {
  listInstalledSkills: (workspacePath?: string, projectId?: string): Promise<InstalledSkill[]> =>
    fetchJson(
      `/api/skills/installed${buildQuery({
        workspace_path: workspacePath || undefined,
        project_id: projectId || undefined,
      })}`,
    ),
  getInstalledSkillDetail: (
    scope: SkillScope,
    name: string,
    workspacePath?: string,
    projectId?: string,
  ): Promise<InstalledSkillDetail> =>
    fetchJson(
      `/api/skills/installed/${enc(scope)}/${enc(name)}${buildQuery({
        workspace_path: workspacePath || undefined,
        project_id: projectId || undefined,
      })}`,
    ),
  updateSkillContent: (
    scope: SkillScope,
    name: string,
    content: string,
    workspacePath?: string,
    projectId?: string,
  ): Promise<InstalledSkillDetail> =>
    sendJson(
      "PUT",
      `/api/skills/installed/${enc(scope)}/${enc(name)}${buildQuery({
        project_id: projectId || undefined,
      })}`,
      { content, workspace_path: workspacePath || undefined },
    ),
  setSkillEnabled: (
    projectId: string,
    name: string,
    enabled: boolean,
  ): Promise<SkillStateResponse> =>
    sendJson("PATCH", "/api/skills/state", {
      project_id: projectId,
      name,
      enabled,
    }),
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
  inspectGitHubSkills: (url: string): Promise<GitHubInspectResponse> =>
    postJson("/api/skills/github/inspect", { url }),
  installGitHubSkills: (req: GitHubBatchInstallRequest): Promise<GitHubBatchInstallResponse> =>
    postJson("/api/skills/github/install", req),
  uploadSkill: (params: {
    file: File;
    scope: "global" | "workspace";
    workspacePath?: string;
    overwrite?: boolean;
    skillId?: string;
  }): Promise<InstalledSkill> => {
    const fd = new FormData();
    fd.append("file", params.file);
    fd.append("scope", params.scope);
    if (params.workspacePath) fd.append("workspace_path", params.workspacePath);
    if (params.overwrite) fd.append("overwrite", "true");
    if (params.skillId) fd.append("skill_id", params.skillId);
    return postFormData("/api/skills/upload", fd);
  },
  deleteSkill: (scope: SkillScope, name: string, workspacePath?: string): Promise<void> =>
    del(
      `/api/skills/${enc(scope)}/${enc(name)}${buildQuery({
        workspace_path: workspacePath || undefined,
      })}`,
    ),
};
