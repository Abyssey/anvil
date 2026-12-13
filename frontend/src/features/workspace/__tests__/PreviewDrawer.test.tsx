import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@astryxdesign/core/theme";
import { defaultThemeSlug, themes } from "@/astryx-themes";
import { PreviewDrawer } from "../components/PreviewDrawer";
import { extractLocalPreviewUrls, normalizeLocalPreviewUrl } from "../previewUrls";
import { useWorkspaceStore } from "../store";

describe("previewUrls validation & extraction", () => {
  it("accepts localhost, 127.0.0.1, and bare port numbers", () => {
    expect(normalizeLocalPreviewUrl("http://localhost:5173")).toEqual({
      ok: true,
      url: "http://localhost:5173/",
    });
    expect(normalizeLocalPreviewUrl("127.0.0.1:8080/app?x=1")).toEqual({
      ok: true,
      url: "http://127.0.0.1:8080/app?x=1",
    });
    expect(normalizeLocalPreviewUrl("3000")).toEqual({
      ok: true,
      url: "http://localhost:3000/",
    });
    expect(normalizeLocalPreviewUrl(":8776/demo")).toEqual({
      ok: true,
      url: "http://localhost:8776/demo",
    });
  });

  it("rejects non-loopback hosts, non-http protocols, credentials, and missing ports", () => {
    for (const bad of [
      "https://example.com:443",
      "http://example.com:3000",
      "http://localhost.evil.com:3000",
      "http://192.168.1.10:3000",
      "https://localhost:5173",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,hello",
      "http://user:pass@localhost:3000",
      "http://localhost",
      "http://localhost:99999",
    ]) {
      expect(normalizeLocalPreviewUrl(bad).ok).toBe(false);
    }
  });

  it("extracts deduplicated loopback URLs most-recent-first", () => {
    const urls = extractLocalPreviewUrls([
      "Started server on http://localhost:3000/dashboard.",
      "Also check https://example.com and http://127.0.0.1:5173/preview!",
      "Repeat: http://localhost:3000/dashboard",
    ]);
    expect(urls).toEqual([
      "http://localhost:3000/dashboard",
      "http://127.0.0.1:5173/preview",
    ]);
  });
});

describe("PreviewDrawer", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({ workspacePath: "/tmp/preview-test-project" });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("loads detected localhost URL, switches Desktop/Mobile 390px, rejects external URLs, and cleans up iframe on unmount", () => {
    const { container, unmount } = render(
      <Theme theme={themes[defaultThemeSlug]}>
        <PreviewDrawer detectedUrls={["http://127.0.0.1:8776/"]} />
      </Theme>,
    );

    const iframe = container.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toBe("http://127.0.0.1:8776/");
    expect(iframe?.getAttribute("sandbox")).toContain("allow-scripts");
    expect(iframe?.getAttribute("data-preview-viewport")).toBe("desktop");

    // Switch viewport to Mobile 390px
    fireEvent.click(screen.getByRole("radio", { name: "Mobile 390px" }));
    expect(iframe?.getAttribute("data-preview-viewport")).toBe("mobile");
    expect(iframe?.style.width).toBe("390px");

    // Reject external non-localhost URL with visible warning banner
    const input = screen.getByLabelText("Preview URL");
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Load preview URL" }));
    expect(screen.getByText(/Only http:\/\/ loopback URLs/i)).toBeTruthy();
    // Active iframe stays on the safe localhost URL
    expect(iframe?.getAttribute("src")).toBe("http://127.0.0.1:8776/");

    // Unmount cleanly removes iframe and resets src to about:blank
    unmount();
    expect(iframe?.getAttribute("src")).toBe("about:blank");
    expect(container.querySelector("iframe")).toBeNull();
  });
});
