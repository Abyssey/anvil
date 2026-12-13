export type PreviewViewport = "desktop" | "mobile";

export interface PreviewFrameHandle {
  setUrl: (url: string) => void;
  setViewport: (viewport: PreviewViewport) => void;
  reload: () => void;
  destroy: () => void;
}

interface MountPreviewFrameOptions {
  readonly url: string;
  readonly viewport: PreviewViewport;
  readonly onLoad?: () => void;
  readonly onError?: () => void;
}

function applyViewportStyle(iframe: HTMLIFrameElement, viewport: PreviewViewport): void {
  iframe.style.display = "block";
  iframe.style.backgroundColor = "#ffffff";
  iframe.style.flex = "1 1 auto";
  if (viewport === "mobile") {
    iframe.style.width = "390px";
    iframe.style.maxWidth = "100%";
    iframe.style.height = "100%";
    iframe.style.minHeight = "640px";
    iframe.style.border = "1px solid var(--ax-border-subtle, #404040)";
    iframe.style.borderRadius = "12px";
  } else {
    iframe.style.width = "100%";
    iframe.style.maxWidth = "100%";
    iframe.style.height = "100%";
    iframe.style.minHeight = "480px";
    iframe.style.border = "0";
    iframe.style.borderRadius = "0";
  }
}

export function mountPreviewFrame(
  host: HTMLElement,
  options: MountPreviewFrameOptions,
): PreviewFrameHandle {
  const iframe = document.createElement("iframe");
  iframe.title = "Live localhost preview";
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-popups allow-modals",
  );
  iframe.referrerPolicy = "no-referrer";
  iframe.setAttribute("data-preview-viewport", options.viewport);
  applyViewportStyle(iframe, options.viewport);

  let currentUrl = options.url;
  let reloadRafId: number | null = null;
  let destroyed = false;

  const handleLoad = (): void => {
    if (!destroyed && iframe.src !== "about:blank") {
      options.onLoad?.();
    }
  };
  const handleError = (): void => {
    if (!destroyed) {
      options.onError?.();
    }
  };

  iframe.addEventListener("load", handleLoad);
  iframe.addEventListener("error", handleError);
  iframe.src = currentUrl;
  host.replaceChildren(iframe);

  return {
    setUrl(nextUrl: string) {
      if (destroyed) return;
      currentUrl = nextUrl;
      iframe.src = nextUrl;
    },
    setViewport(nextViewport: PreviewViewport) {
      if (destroyed) return;
      iframe.setAttribute("data-preview-viewport", nextViewport);
      applyViewportStyle(iframe, nextViewport);
    },
    reload() {
      if (destroyed) return;
      if (reloadRafId !== null) {
        window.cancelAnimationFrame(reloadRafId);
      }
      iframe.src = "about:blank";
      reloadRafId = window.requestAnimationFrame(() => {
        reloadRafId = null;
        if (!destroyed) {
          iframe.src = currentUrl;
        }
      });
    },
    destroy() {
      destroyed = true;
      if (reloadRafId !== null) {
        window.cancelAnimationFrame(reloadRafId);
        reloadRafId = null;
      }
      iframe.removeEventListener("load", handleLoad);
      iframe.removeEventListener("error", handleError);
      iframe.src = "about:blank";
      iframe.remove();
      host.replaceChildren();
    },
  };
}
