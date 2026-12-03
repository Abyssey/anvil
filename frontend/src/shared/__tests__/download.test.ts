import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadFromUrl, downloadTextFile, extractFilenameFromDisposition } from "../download";
import { ApiError } from "../http";

function stubObjectUrl(returnUrl: string) {
  const prevCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const prevRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  const createSpy = vi.fn().mockReturnValue(returnUrl);
  const revokeSpy = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createSpy,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeSpy,
  });
  return {
    createSpy,
    revokeSpy,
    restore() {
      if (prevCreate) Object.defineProperty(URL, "createObjectURL", prevCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
      if (prevRevoke) Object.defineProperty(URL, "revokeObjectURL", prevRevoke);
      else Reflect.deleteProperty(URL, "revokeObjectURL");
    },
  };
}

describe("shared download helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts RFC 5987 UTF-8 and quoted filenames from Content-Disposition", () => {
    expect(
      extractFilenameFromDisposition(
        "attachment; filename=\"fallback.bin\"; filename*=UTF-8''%EC%84%A4%EA%B3%84%EB%8F%84.bin",
      ),
    ).toBe("설계도.bin");
    expect(extractFilenameFromDisposition('attachment; filename="README.md"')).toBe("README.md");
    expect(extractFilenameFromDisposition(null)).toBeNull();
  });

  it("downloads text artifacts via object URL and cleans up object URL", () => {
    vi.useFakeTimers();
    const urlStub = stubObjectUrl("blob:text-1");
    try {
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => undefined);

      downloadTextFile("# Walkthrough\nUpdated files.", "walkthrough.md");

      expect(urlStub.createSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      vi.runAllTimers();
      expect(urlStub.revokeSpy).toHaveBeenCalledWith("blob:text-1");
    } finally {
      urlStub.restore();
      vi.useRealTimers();
    }
  });

  it("fetches binary files via downloadFromUrl and throws ApiError on failure", async () => {
    vi.useFakeTimers();
    const urlStub = stubObjectUrl("blob:bin-1");
    try {
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => undefined);

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "Content-Disposition": 'attachment; filename="diagram.png"' },
          }),
        ),
      );

      await downloadFromUrl("/api/workspace/download?path=%2Frepo&rel_path=diagram.png", "fallback");
      expect(urlStub.createSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: { code: "PATH_ESCAPE", message: "Path escape denied" } }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          ),
        ),
      );
      await expect(downloadFromUrl("/api/workspace/download?bad=1", "fallback")).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError && err.status === 403 && err.code === "PATH_ESCAPE",
      );
    } finally {
      urlStub.restore();
      vi.useRealTimers();
    }
  });
});
