import { useEffect, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  HStack,
  Icon,
  IconButton,
  StackItem,
  Switch,
  Text,
  VStack,
} from "@astryxdesign/core";
import {
  ArrowLeftIcon,
  BoltIcon,
  CpuChipIcon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { formatErrorMessage } from "@/shared/errors";
import { ConfirmAlert, ModalFrame, renderCompactIcon } from "@/shared/ui";
import { mcpApi } from "../mcpApi";
import { useMcpStore } from "../mcpStore";
import type { McpServerConfig, McpTestResult } from "../mcpTypes";
import { McpServerForm } from "./McpServerForm";

export interface McpDialogProps {
  isOpen: boolean;
  workspacePath: string;
  projectId?: string | null;
  onClose: () => void;
}

export function McpDialog({ isOpen, workspacePath, projectId, onClose }: McpDialogProps) {
  const servers = useMcpStore((s) => s.servers);
  const isLoading = useMcpStore((s) => s.isLoading);
  const refreshServers = useMcpStore((s) => s.refreshServers);
  const toggleServerEnabled = useMcpStore((s) => s.toggleServerEnabled);

  const [editing, setEditing] = useState<McpServerConfig | "new" | null>(null);
  const [pendingDelete, setPendingDelete] = useState<McpServerConfig | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [testByKey, setTestByKey] = useState<Record<string, McpTestResult>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const wsPath = workspacePath || undefined;
  const pid = projectId || undefined;

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setNotice(null);
      setEditing(null);
      setPendingDelete(null);
      void refreshServers(wsPath, pid);
    }
  }, [isOpen, wsPath, pid, refreshServers]);

  const serverKey = (s: McpServerConfig) => `${s.scope}:${s.name}`;

  const handleToggle = async (srv: McpServerConfig, enabled: boolean) => {
    if (!pid || togglingKey) return;
    const key = serverKey(srv);
    setTogglingKey(key);
    setError(null);
    try {
      await toggleServerEnabled(pid, srv.name, enabled, wsPath);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to update MCP server state"));
    } finally {
      setTogglingKey(null);
    }
  };

  const handleTest = async (srv: McpServerConfig) => {
    const key = serverKey(srv);
    setTestingKey(key);
    setError(null);
    try {
      const res = await mcpApi.testServer({
        name: srv.name,
        scope: srv.scope,
        transport: srv.transport,
        command: srv.command,
        args: srv.args,
        env: srv.env,
        cwd: srv.cwd,
        url: srv.url,
        headers: srv.headers,
        workspace_path: srv.scope === "project" ? workspacePath : null,
      });
      setTestByKey((prev) => ({ ...prev, [key]: res }));
    } catch (err) {
      setError(formatErrorMessage(err, `Failed to test "${srv.name}"`));
    } finally {
      setTestingKey(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || isDeleting) return;
    const target = pendingDelete;
    setIsDeleting(true);
    setError(null);
    setNotice(null);
    try {
      await mcpApi.deleteServer(target.scope, target.name, wsPath);
      await refreshServers(wsPath, pid);
      setNotice(`Removed MCP server "${target.name}" from ${target.scope} config.`);
    } catch (err) {
      setError(formatErrorMessage(err, "Failed to delete MCP server"));
    } finally {
      setPendingDelete(null);
      setIsDeleting(false);
    }
  };

  return (
    <>
      <ModalFrame
        isOpen={isOpen}
        onClose={onClose}
        width={720}
        maxHeight="88dvh"
        title="MCP Servers"
        subtitle="Connect external tools via Model Context Protocol (FastMCP + LangChain)."
        isScrollable
        footer={
          editing ? undefined : (
            <HStack hAlign="between" vAlign="center" gap={2} width="100%">
              <StackItem size="fill">
                <Text type="supporting" color="secondary">
                  Ask mode exposes read-only MCP tools only; Plan/Auto requires approval for non-read-only tools.
                </Text>
              </StackItem>
              <StackItem size="static">
                <Button label="Done" variant="secondary" onClick={onClose} />
              </StackItem>
            </HStack>
          )
        }
      >
        {editing ? (
          <VStack gap={3} width="100%">
            <HStack hAlign="start">
              <Button
                label="Back to servers"
                variant="ghost"
                size="sm"
                icon={renderCompactIcon(ArrowLeftIcon)}
                onClick={() => setEditing(null)}
              />
            </HStack>
            <McpServerForm
              initial={editing === "new" ? null : editing}
              workspacePath={workspacePath}
              projectId={pid}
              onCancel={() => setEditing(null)}
              onSaved={async (saved) => {
                await refreshServers(wsPath, pid);
                setNotice(`Saved MCP server "${saved.name}" (${saved.scope}).`);
                setEditing(null);
              }}
            />
          </VStack>
        ) : (
          <VStack gap={3} width="100%">
            <HStack hAlign="between" vAlign="center" gap={2} width="100%">
              <Text type="supporting" color="secondary">
                {`${servers.length} configured ${servers.length === 1 ? "server" : "servers"}`}
              </Text>
              <Button
                label="Add Server"
                variant="primary"
                size="sm"
                icon={renderCompactIcon(PlusIcon)}
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setEditing("new");
                }}
              />
            </HStack>

            {error && <Banner status="error" title={error} />}
            {notice && <Banner status="success" title={notice} />}

            {isLoading && servers.length === 0 ? (
              <Text type="supporting" color="secondary">
                Loading MCP servers...
              </Text>
            ) : servers.length === 0 ? (
              <EmptyState
                isCompact
                icon={<Icon icon={CpuChipIcon} size="md" color="secondary" />}
                title="No MCP servers configured"
                description="Add a stdio, Streamable HTTP, or SSE MCP server to bind external tools into your coding agent."
              />
            ) : (
              <VStack gap={2} width="100%">
                {servers.map((srv) => {
                  const key = serverKey(srv);
                  const tr = testByKey[key];
                  const endpointSummary =
                    srv.transport === "stdio"
                      ? [srv.command, ...srv.args].filter(Boolean).join(" ")
                      : (srv.url ?? "");
                  return (
                    <Card key={key} padding={3}>
                      <VStack gap={2} width="100%">
                        <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
                          <HStack gap={1.5} vAlign="center" wrap="wrap">
                            <Text type="label" weight="semibold">
                              {srv.name}
                            </Text>
                            <Badge
                              label={srv.scope === "project" ? "Project" : "Global"}
                              variant={srv.scope === "project" ? "success" : "info"}
                            />
                            <Badge label={srv.transport} variant="neutral" />
                            {!srv.enabled && <Badge label="Disabled" variant="neutral" />}
                          </HStack>
                          <HStack gap={1.5} vAlign="center">
                            <Button
                              label="Test"
                              variant="ghost"
                              size="sm"
                              icon={renderCompactIcon(BoltIcon)}
                              isLoading={testingKey === key}
                              onClick={() => void handleTest(srv)}
                            />
                            <IconButton
                              label={`Edit ${srv.name}`}
                              tooltip="Edit server"
                              variant="ghost"
                              size="sm"
                              icon={renderCompactIcon(PencilSquareIcon)}
                              onClick={() => setEditing(srv)}
                            />
                            <Switch
                              size="sm"
                              label={`Enable ${srv.name}`}
                              isLabelHidden
                              value={srv.enabled}
                              isLoading={togglingKey === key}
                              isDisabled={!pid}
                              onChange={(checked) => void handleToggle(srv, checked)}
                            />
                            <IconButton
                              label={`Delete ${srv.name}`}
                              tooltip="Delete server"
                              variant="ghost"
                              size="sm"
                              icon={renderCompactIcon(TrashIcon)}
                              onClick={() => setPendingDelete(srv)}
                            />
                          </HStack>
                        </HStack>

                        <Text type="supporting" color="secondary" maxLines={1}>
                          {srv.description || endpointSummary}
                        </Text>

                        {tr && (
                          <Banner
                            status={tr.ok ? "success" : "error"}
                            collapsible={false}
                            title={
                              tr.ok
                                ? `Connected · ${tr.tool_count} tool${tr.tool_count === 1 ? "" : "s"}`
                                : (tr.error ?? "Connection failed")
                            }
                          >
                            {tr.ok && tr.tools.length > 0 && (
                              <HStack gap={1} wrap="wrap">
                                {tr.tools.slice(0, 10).map((t) => (
                                  <Badge
                                    key={t.qualified_name}
                                    label={`${t.name}${t.read_only ? " · RO" : ""}`}
                                    variant={t.read_only ? "success" : "warning"}
                                  />
                                ))}
                              </HStack>
                            )}
                          </Banner>
                        )}
                      </VStack>
                    </Card>
                  );
                })}
              </VStack>
            )}
          </VStack>
        )}
      </ModalFrame>
      <ConfirmAlert
        isOpen={pendingDelete !== null}
        isBusy={isDeleting}
        title={`Remove MCP server "${pendingDelete?.name ?? ""}"?`}
        description={
          pendingDelete
            ? `This removes "${pendingDelete.name}" from ${pendingDelete.scope === "project" ? ".mcp.json" : "global mcp.json"}.`
            : ""
        }
        actionLabel="Remove Server"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
