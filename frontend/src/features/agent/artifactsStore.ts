import { create } from "zustand";
import { artifactsApi } from "./artifactsApi";
import { EMPTY_ARTIFACTS, type ArtifactBundle, type ArtifactDoc, type ArtifactKind } from "./artifactTypes";

export interface ArtifactsStoreState {
  artifacts: ArtifactBundle;
  activeArtifactTab: ArtifactKind;
  setArtifacts: (artifacts: ArtifactBundle) => void;
  upsertArtifact: (doc: ArtifactDoc) => void;
  setActiveArtifactTab: (tab: ArtifactKind) => void;
  refreshArtifacts: (sessionId?: string | null) => Promise<void>;
  reset: () => void;
}

export const useArtifactsStore = create<ArtifactsStoreState>((set) => ({
  artifacts: EMPTY_ARTIFACTS,
  activeArtifactTab: "walkthrough",
  setArtifacts: (artifacts) => set({ artifacts }),
  upsertArtifact: (doc) =>
    set((s) => ({
      artifacts: {
        ...s.artifacts,
        artifacts: [...s.artifacts.artifacts.filter((a) => a.kind !== doc.kind), doc],
      },
      activeArtifactTab: doc.kind,
    })),
  setActiveArtifactTab: (activeArtifactTab) => set({ activeArtifactTab }),
  refreshArtifacts: async (sessionId) => {
    if (!sessionId) {
      set({ artifacts: EMPTY_ARTIFACTS });
      return;
    }
    try {
      const bundle = await artifactsApi.listArtifacts(sessionId);
      set({ artifacts: bundle });
    } catch {
      // Ignore background artifact fetch errors
    }
  },
  reset: () => set({ artifacts: EMPTY_ARTIFACTS, activeArtifactTab: "walkthrough" }),
}));
