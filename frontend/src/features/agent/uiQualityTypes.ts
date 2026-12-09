export type UiQualityMode = "off" | "balanced" | "strict";

export interface UiQualityState {
  project_id: string | null;
  mode: UiQualityMode;
  auto_fix: boolean;
  max_fix_rounds: number;
  sidecar_available: boolean;
  oxlint_available: boolean;
  stylelint_available: boolean;
  systomic_version: string | null;
  target_has_custom_config: boolean;
  setup_hint: string | null;
}

export interface UiQualityUpdateRequest {
  project_id: string;
  mode: UiQualityMode;
  auto_fix: boolean;
}
