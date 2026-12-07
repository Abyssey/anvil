import { useEffect, useState } from "react";
import { Banner, Button, HStack, Switch, Text, TextInput, VStack } from "@astryxdesign/core";
import {
  DEFAULT_LLM_SETTINGS,
  inferModelContextWindow,
  isLLMConfigured,
  type LLMSettings,
} from "@/shared/settings";
import { formatErrorMessage } from "@/shared/errors";
import { agentApi } from "../api";
import { useAgentStore } from "../store";

export interface LlmSettingsPaneProps {
  isActive: boolean;
  onSaved?: () => void;
  onDone?: () => void;
}

export function LlmSettingsPane({ isActive, onSaved, onDone }: LlmSettingsPaneProps) {
  const settings = useAgentStore((s) => s.settings);
  const updateSettings = useAgentStore((s) => s.updateSettings);
  const clearSettings = useAgentStore((s) => s.clearSettings);

  const [draft, setDraft] = useState<LLMSettings>(settings);
  const [contextWindowInput, setContextWindowInput] = useState<string>(
    settings.contextWindow != null ? String(settings.contextWindow) : "",
  );
  const [pingResult, setPingResult] = useState<{ status: "success" | "error"; text: string } | null>(
    null,
  );
  const [isTesting, setIsTesting] = useState(false);

  useEffect(() => {
    if (isActive) {
      setDraft(settings);
      setContextWindowInput(settings.contextWindow != null ? String(settings.contextWindow) : "");
      setPingResult(null);
    }
  }, [isActive, settings]);

  const handleTest = async () => {
    if (!isLLMConfigured(draft)) {
      return setPingResult({
        status: "error",
        text: "Enter a valid http(s) Endpoint URL, Model ID, and API Key first.",
      });
    }
    setIsTesting(true);
    setPingResult(null);
    try {
      const res = await agentApi.pingLLM(draft);
      setPingResult({ status: "success", text: `Connected to ${res.base_url} (${res.model}).` });
    } catch (err) {
      setPingResult({ status: "error", text: formatErrorMessage(err, "Connection failed.") });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <VStack gap={3} width="100%">
      <Text type="supporting" color="secondary">
        OpenAI-compatible provider credentials (stored in your browser only).
      </Text>
      <TextInput
        label="Endpoint URL"
        type="url"
        width="100%"
        value={draft.baseUrl}
        onChange={(baseUrl) => setDraft((p) => ({ ...p, baseUrl }))}
        placeholder="http://localhost:8001/v1"
        description="Base URL for any OpenAI-compatible local or remote endpoint (vLLM, SGLang, Ollama, LM Studio, llama.cpp)."
        isRequired
        hasAutoFocus
      />
      <TextInput
        label="Model ID"
        width="100%"
        value={draft.model}
        onChange={(model) => setDraft((p) => ({ ...p, model }))}
        placeholder="Enter model ID served by your endpoint"
        isRequired
      />
      <TextInput
        label="API Key"
        type="password"
        width="100%"
        value={draft.apiKey}
        onChange={(apiKey) => setDraft((p) => ({ ...p, apiKey }))}
        placeholder="sk-..."
        description="Sent via X-LLM-Api-Key header per request; never saved on the server."
        hasClear
        isRequired
      />
      <Switch
        label="Enable Thinking"
        description="Stream reasoning_content or <think> traces into collapsible blocks when supported."
        value={draft.enableThinking}
        onChange={(enableThinking) => setDraft((p) => ({ ...p, enableThinking }))}
      />
      <TextInput
        label="Context Window (tokens)"
        width="100%"
        value={contextWindowInput}
        onChange={(val) => {
          const digits = val.replace(/[^0-9]/g, "");
          setContextWindowInput(digits);
          const num = Number(digits);
          setDraft((p) => ({
            ...p,
            contextWindow: digits && Number.isFinite(num) && num >= 1024 ? Math.floor(num) : null,
          }));
        }}
        placeholder={`Auto (${inferModelContextWindow(draft.model).toLocaleString()})`}
        description="Optional limit for context meter and auto-compaction threshold (min 1,024; blank uses model default)."
        hasClear
      />
      {pingResult && <Banner status={pingResult.status} title={pingResult.text} />}
      <HStack hAlign="between" vAlign="center" gap={2} width="100%" wrap="wrap">
        <HStack gap={2}>
          <Button
            label="Test Connection"
            variant="ghost"
            size="sm"
            isLoading={isTesting}
            onClick={() => void handleTest()}
          />
          <Button
            label="Clear"
            variant="ghost"
            size="sm"
            onClick={() => {
              clearSettings();
              setDraft({ ...DEFAULT_LLM_SETTINGS });
              setContextWindowInput("");
              setPingResult(null);
            }}
          />
        </HStack>
        <HStack gap={2}>
          {onDone && <Button label="Cancel" variant="secondary" onClick={onDone} />}
          <Button
            label="Save"
            variant="primary"
            isDisabled={!isLLMConfigured(draft)}
            onClick={() => {
              updateSettings(draft);
              onSaved?.();
              onDone?.();
            }}
          />
        </HStack>
      </HStack>
    </VStack>
  );
}
