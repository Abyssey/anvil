import { useEffect, useState } from "react";
import { Banner, Button, HStack, Switch, TextInput, VStack } from "@astryxdesign/core";
import { apiClient } from "../../api/client";
import { DEFAULT_LLM_SETTINGS, isLLMConfigured, type LLMSettings } from "../../state/settings";
import { useWorkspace } from "../../state/workspaceContext";
import { errMsg, ModalFrame } from "../workspace/AppErrorBoundary";

export function SettingsDialog() {
  const { state, actions } = useWorkspace();
  const [draft, setDraft] = useState<LLMSettings>(state.settings);
  const [pingResult, setPingResult] = useState<{ status: "success" | "error"; text: string } | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  useEffect(() => {
    if (state.settingsOpen) { setDraft(state.settings); setPingResult(null); }
  }, [state.settingsOpen, state.settings]);
  const handleTest = async () => {
    if (!isLLMConfigured(draft)) {
      return setPingResult({
        status: "error", text: "Enter a valid http(s) Endpoint URL, Model ID, and API Key first.",
      });
    }
    setIsTesting(true);
    setPingResult(null);
    try {
      const res = await apiClient.pingLLM(draft);
      setPingResult({ status: "success", text: `Connected to ${res.base_url} (${res.model}).` });
    } catch (err) {
      setPingResult({ status: "error", text: errMsg(err, "Connection failed.") });
    } finally {
      setIsTesting(false);
    }
  };
  return (
    <ModalFrame
      isOpen={state.settingsOpen} onClose={actions.closeSettings} width={480}
      title="LLM Endpoint Settings"
      subtitle="OpenAI-compatible provider credentials (stored in your browser only)."
      footer={
        <HStack hAlign="between" vAlign="center" width="100%">
          <HStack gap={2}>
            <Button label="Test Connection" variant="ghost" size="sm" isLoading={isTesting} onClick={() => void handleTest()} />
            <Button label="Clear" variant="ghost" size="sm"
              onClick={() => { actions.clearSettings(); setDraft({ ...DEFAULT_LLM_SETTINGS }); setPingResult(null); }}
            />
          </HStack>
          <HStack gap={2}>
            <Button label="Cancel" variant="secondary" onClick={actions.closeSettings} />
            <Button label="Save" variant="primary" isDisabled={!isLLMConfigured(draft)}
              onClick={() => { actions.updateSettings(draft); actions.closeSettings(); }} />
          </HStack>
        </HStack>
      }
    >
      <VStack gap={4} width="100%">
        <TextInput
          label="Endpoint URL" type="url" width="100%" value={draft.baseUrl}
          onChange={(baseUrl) => setDraft((p) => ({ ...p, baseUrl }))}
          placeholder="http://localhost:8001/v1"
          description="Base URL for any OpenAI-compatible API (DashScope, vLLM, SGLang, OpenAI)."
          isRequired hasAutoFocus
        />
        <TextInput label="Model ID" width="100%" value={draft.model}
          onChange={(model) => setDraft((p) => ({ ...p, model }))} placeholder="qwen3.8-flash" isRequired />
        <TextInput label="API Key" type="password" width="100%" value={draft.apiKey}
          onChange={(apiKey) => setDraft((p) => ({ ...p, apiKey }))} placeholder="sk-..."
          description="Sent via X-LLM-Api-Key header per request; never saved on the server." hasClear isRequired />
        <Switch label="Enable Thinking"
          description="Stream Qwen 3.8 Flash reasoning_content traces into collapsible blocks."
          value={draft.enableThinking} onChange={(enableThinking) => setDraft((p) => ({ ...p, enableThinking }))} />
        {pingResult && <Banner status={pingResult.status} title={pingResult.text} />}
      </VStack>
    </ModalFrame>
  );
}
