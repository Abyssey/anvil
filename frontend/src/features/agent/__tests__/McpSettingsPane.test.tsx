import { Theme } from "@astryxdesign/core/theme";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { McpSettingsPane } from "../components/McpSettingsPane";
import { mcpApi } from "../mcpApi";
import { useMcpStore } from "../mcpStore";
import type { McpServerConfig } from "../mcpTypes";

const SEED_SERVERS: McpServerConfig[] = [
  {
    name: "github",
    scope: "global",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    env: { GITHUB_TOKEN: "••••••••" },
    headers: {},
    enabled: true,
    description: "GitHub tools",
    secret_keys: ["env:GITHUB_TOKEN"],
  },
];

describe("McpSettingsPane", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useMcpStore.getState().reset();
  });

  it("lists servers, runs live connection test with read-only badges, adds a server, and deletes", async () => {
    vi.spyOn(mcpApi, "listServers").mockResolvedValue(SEED_SERVERS);
    const testSpy = vi.spyOn(mcpApi, "testServer").mockResolvedValue({
      ok: true,
      server_name: "github",
      tool_count: 2,
      tools: [
        {
          name: "list_issues",
          qualified_name: "mcp__github__list_issues",
          description: "List issues",
          read_only: true,
          destructive: false,
        },
        {
          name: "create_issue",
          qualified_name: "mcp__github__create_issue",
          description: "Create issue",
          read_only: false,
          destructive: false,
        },
      ],
    });
    const upsertSpy = vi.spyOn(mcpApi, "upsertServer").mockResolvedValue({
      name: "docs",
      scope: "global",
      transport: "http",
      args: [],
      env: {},
      url: "http://127.0.0.1:4001/mcp",
      headers: {},
      enabled: true,
      description: "",
      secret_keys: [],
    });
    const deleteSpy = vi.spyOn(mcpApi, "deleteServer").mockResolvedValue(undefined);

    render(
      <Theme theme={themes[defaultThemeSlug]}>
        <McpSettingsPane isActive workspacePath="/repo" projectId="proj-1" />
      </Theme>,
    );

    expect(await screen.findByText("github")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(testSpy).toHaveBeenCalled());
    expect(await screen.findByText(/Connected · 2 tools/i)).toBeInTheDocument();
    expect(screen.getByText("list_issues · RO")).toBeInTheDocument();

    // Open Add Server form, switch to Streamable HTTP, and save
    fireEvent.click(screen.getByRole("button", { name: "Add Server" }));
    fireEvent.click(screen.getByRole("radio", { name: "Streamable HTTP" }));
    fireEvent.change(screen.getByLabelText(/Server Name/i), { target: { value: "docs" } });
    fireEvent.change(screen.getByLabelText(/Server URL/i), {
      target: { value: "http://127.0.0.1:4001/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Server" }));

    await waitFor(() =>
      expect(upsertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "docs",
          transport: "http",
          url: "http://127.0.0.1:4001/mcp",
        }),
      ),
    );
    expect(await screen.findByText(/Saved MCP server "docs"/i)).toBeInTheDocument();

    // Delete server via confirmation alert
    fireEvent.click(screen.getByRole("button", { name: "Delete github" }));
    const alert = screen.getByRole("alertdialog");
    fireEvent.click(within(alert).getByRole("button", { name: "Remove Server" }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith("global", "github", "/repo"));
  });
});
