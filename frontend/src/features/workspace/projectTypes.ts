export interface Project {
  id: string;
  name: string;
  path: string;
  is_pinned?: boolean;
  is_git_repo: boolean;
  branch: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectMemory {
  project_id: string;
  content: string;
  updated_at: string | null;
  has_repo_agents_md: boolean;
  max_bytes: number;
}
