export type { LLMSettings } from "@/shared/settings";

export interface LlmPingResult {
  ok: boolean;
  base_url: string;
  model: string;
}

export interface PromptPreviewResponse {
  workspace_path: string;
  mode: string;
  base_guidance: string;
  mode_prompt: string;
  assembled_system_prompt: string;
  repo_agents_md: string;
  memory_template: string;
  subagent_prompts: Record<string, string>;
}
