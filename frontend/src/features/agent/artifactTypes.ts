export type ArtifactKind = "implementation_plan" | "task" | "walkthrough";

export interface ArtifactDoc {
  kind: ArtifactKind;
  title: string;
  content: string;
  updated_at: string;
}

export interface ArtifactVersion {
  version: number;
  content: string;
  created_at: string;
}

export interface FileHunks {
  path: string;
  hunks: string[];
}

export interface WalkthroughChunk {
  id: string;
  title: string;
  explanation: string;
  file_hunks: FileHunks[];
}

export interface WalkthroughPlan {
  git_head: string;
  chunks: WalkthroughChunk[];
  other_files: string[];
}

export interface ArtifactBundle {
  artifacts: ArtifactDoc[];
  walkthrough_plan: WalkthroughPlan | null;
  plan_versions?: ArtifactVersion[];
}

export const EMPTY_ARTIFACTS: ArtifactBundle = {
  artifacts: [],
  walkthrough_plan: null,
  plan_versions: [],
};
