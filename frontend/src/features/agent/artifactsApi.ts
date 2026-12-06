import { enc, fetchJson, postJson } from "@/shared/http";
import type { ArtifactBundle, ArtifactKind } from "./artifactTypes";

export const artifactsApi = {
  listArtifacts: (sessionId: string): Promise<ArtifactBundle> =>
    fetchJson(`/api/sessions/${enc(sessionId)}/artifacts`),
  saveArtifactToWorkspace: (
    sessionId: string,
    kind: ArtifactKind,
    workspacePath: string,
    relativePath: string,
  ): Promise<{ saved_path: string }> =>
    postJson(`/api/sessions/${enc(sessionId)}/artifacts/${enc(kind)}/save`, {
      workspace_path: workspacePath,
      relative_path: relativePath,
    }),
};
