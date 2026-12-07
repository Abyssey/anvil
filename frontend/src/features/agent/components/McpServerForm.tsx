import { useState } from "react";
import {
  Badge,
  Banner,
  Button,
  HStack,
  SegmentedControl,
  SegmentedControlItem,
  Text,
  TextArea,
  TextInput,
  VStack,
} from "@astryxdesign/core";
import { formatErrorMessage } from "@/shared/errors";
import { mcpApi } from "../mcpApi";
import type {
  McpScope,
  McpServerConfig,
  McpServerUpsertRequest,
  McpTestResult,
  McpTransport,
} from "../mcpTypes";

export interface McpServerFormProps {
  initial?: McpServerConfig | null;
  workspacePath: string;
  projectId?: string | null;
  onCancel: () => void;
  onSaved: (server: McpServerConfig) => Promise<void>;
}

function serializePairs(map: Record<string, string>, sep: "=" | ": "): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join("\n");
}

function parsePairs(raw: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf(sep);
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

export function McpServerForm({
  initial,
  workspacePath,
  projectId,
  onCancel,
  onSaved,
}: McpServerFormProps) {
  const isEditing = Boolean(initial);
  const [name, setName] = useState(initial?.name ?? "");
  const [scope, setScope] = useState<McpScope>(initial?.scope ?? "global");
  const [transport, setTransport] = useState<McpTransport>(initial?.transport ?? "stdio");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [argsText, setArgsText] = useState((initial?.args ?? []).join(" "));
  const [envText, setEnvText] = useState(serializePairs(initial?.env ?? {}, "="));
  const [cwd, setCwd] = useState(initial?.cwd ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [headersText, setHeadersText] = useState(serializePairs(initial?.headers ?? {}, ": "));
  const [description, setDescription] = useState(initial?.description ?? "");
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const buildPayload = (): McpServerUpsertRequest => {
    const parsedArgs = argsText
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return {
      name: name.trim(),
      scope,
      transport,
      command: transport === "stdio" ? command.trim() : null,
      args: transport === "stdio" ? parsedArgs : [],
      env: transport === "stdio" ? parsePairs(envText, "=") : {},
      cwd: transport === "stdio" ? cwd.trim() || null : null,
      url: transport !== "stdio" ? url.trim() : null,
      headers: transport !== "stdio" ? parsePairs(headersText, ":") : {},
      enabled: initial?.enabled ?? true,
      description: description.trim(),
      workspace_path: scope === "project" ? workspacePath : null,
      project_id: projectId || null,
    };
  };

  const isValid =
    Boolean(name.trim()) &&
    (transport === "stdio" ? Boolean(command.trim()) : /^https?:\/\//.test(url.trim()));

  const handleTest = async () => {
    if (!isValid || isTesting) return;
    setIsTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const p = buildPayload();
      const res = await mcpApi.testServer({
        name: p.name,
        scope: p.scope,
        transport: p.transport,
        command: p.command,
        args: p.args,
        env: p.env,
        cwd: p.cwd,
        url: p.url,
        headers: p.headers,
        workspace_path: p.workspace_path,
      });
      setTestResult(res);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to test MCP server"));
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    if (!isValid || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      const saved = await mcpApi.upsertServer(buildPayload());
      await onSaved(saved);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to save MCP server"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <VStack gap={3} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <SegmentedControl
          label="MCP transport"
          size="sm"
          value={transport}
          onChange={(v) => setTransport(v as McpTransport)}
        >
          <SegmentedControlItem value="stdio" label="Stdio" />
          <SegmentedControlItem value="http" label="Streamable HTTP" />
          <SegmentedControlItem value="sse" label="SSE" />
        </SegmentedControl>
        <SegmentedControl
          label="MCP config scope"
          size="sm"
          value={scope}
          isDisabled={isEditing}
          onChange={(v) => setScope(v as McpScope)}
        >
          <SegmentedControlItem value="global" label="Global (mcp.json)" />
          <SegmentedControlItem value="project" label="Project (.mcp.json)" isDisabled={!workspacePath} />
        </SegmentedControl>
      </HStack>

      <TextInput
        label="Server Name"
        width="100%"
        value={name}
        isDisabled={isEditing}
        onChange={setName}
        placeholder="e.g. github, postgres, docs-search"
        description="Used as tool namespace prefix: mcp__<name>__<tool>."
        isRequired
      />

      {transport === "stdio" ? (
        <>
          <TextInput
            label="Command"
            width="100%"
            value={command}
            onChange={setCommand}
            placeholder="npx, uvx, python, node..."
            isRequired
          />
          <TextInput
            label="Arguments"
            width="100%"
            value={argsText}
            onChange={setArgsText}
            placeholder="-y @modelcontextprotocol/server-filesystem /path"
            description="Space-separated CLI arguments."
          />
          <TextInput
            label="Working Directory (optional)"
            width="100%"
            value={cwd}
            onChange={setCwd}
            placeholder={workspacePath || "/path/to/cwd"}
          />
          <TextArea
            label="Environment Variables (KEY=VALUE per line)"
            width="100%"
            rows={3}
            hasSpellCheck={false}
            value={envText}
            onChange={setEnvText}
            placeholder="GITHUB_TOKEN=ghp_..."
            description="Secret keys (KEY/TOKEN/SECRET/PASSWORD) are masked on read and redacted from logs."
          />
        </>
      ) : (
        <>
          <TextInput
            label="Server URL"
            type="url"
            width="100%"
            value={url}
            onChange={setUrl}
            placeholder={transport === "sse" ? "http://localhost:3001/sse" : "http://localhost:3001/mcp"}
            isRequired
          />
          <TextArea
            label="HTTP Headers (Header: Value per line)"
            width="100%"
            rows={3}
            hasSpellCheck={false}
            value={headersText}
            onChange={setHeadersText}
            placeholder="Authorization: Bearer sk-..."
            description="Header values are masked on read and redacted from logs."
          />
        </>
      )}

      <TextInput
        label="Description (optional)"
        width="100%"
        value={description}
        onChange={setDescription}
        placeholder="Short note about what this MCP server provides"
      />

      {testResult && (
        <Banner
          status={testResult.ok ? "success" : "error"}
          collapsible={false}
          title={
            testResult.ok
              ? `Connected to "${testResult.server_name}" — discovered ${testResult.tool_count} tool${testResult.tool_count === 1 ? "" : "s"}`
              : `Connection failed for "${testResult.server_name}"`
          }
          description={testResult.error ?? undefined}
        >
          {testResult.ok && testResult.tools.length > 0 && (
            <HStack gap={1.5} wrap="wrap">
              {testResult.tools.slice(0, 12).map((t) => (
                <Badge
                  key={t.qualified_name}
                  label={`${t.name}${t.read_only ? " (read-only)" : ""}`}
                  variant={t.read_only ? "success" : "warning"}
                />
              ))}
              {testResult.tools.length > 12 && (
                <Text type="supporting" color="secondary">
                  {`+${testResult.tools.length - 12} more`}
                </Text>
              )}
            </HStack>
          )}
        </Banner>
      )}

      {error && <Banner status="error" collapsible={false} title={error} />}

      <HStack hAlign="between" vAlign="center" gap={2} width="100%">
        <Button
          label="Test Connection"
          variant="ghost"
          size="sm"
          isLoading={isTesting}
          isDisabled={!isValid || isSaving}
          onClick={() => void handleTest()}
        />
        <HStack gap={2}>
          <Button label="Cancel" variant="secondary" isDisabled={isSaving} onClick={onCancel} />
          <Button
            label={isEditing ? "Save Server" : "Add Server"}
            variant="primary"
            isLoading={isSaving}
            isDisabled={!isValid || isTesting}
            onClick={() => void handleSave()}
          />
        </HStack>
      </HStack>
    </VStack>
  );
}
