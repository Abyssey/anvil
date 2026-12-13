import DOMPurify from "dompurify";
import type { RenderOptions } from "pele";

export type MermaidRenderResult =
  | {
      readonly ok: true;
      readonly svg: string;
      readonly width: number;
      readonly height: number;
      readonly repaired: boolean;
      readonly repairedSource?: string;
      readonly fixCount: number;
      readonly diagramType: string;
    }
  | { readonly ok: false; readonly error: string; readonly attemptedRepair: boolean };

export interface MermaidSvgDisplayOptions {
  readonly stageFill?: boolean;
  readonly maxWidthPx?: number;
}

const FALLBACK_BODY_FONT =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif';
const FALLBACK_MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Noto Sans Mono CJK KR", monospace';
const WIDE_ASCII = new Set("WM@%&QOGDHNU");
const NARROW_ASCII = new Set("ilj1.,:;'|!");
const COMPACT_ASCII = new Set("Itfr()[]/-");
const SEQUENCE_HEADER_RE = /^(?:\s*%%[^\r\n]*\r?\n)*\s*sequenceDiagram\b/;
const QUOTED_PARTICIPANT_RE = /^(\s*(?:participant|actor)\s+[^\s"';]+\s+as\s+)"([^"\r\n;]+)"(\s*)$/gm;

const PELE_THEME_VARS: ReadonlyArray<readonly [string, string]> = [
  ["--pele-bg", "var(--color-background-card)"],
  ["--pele-fg", "var(--color-text-primary)"],
  ["--pele-muted", "var(--color-text-secondary)"],
  ["--pele-line", "var(--color-text-secondary)"],
  ["--pele-surface", "var(--color-background-muted)"],
  ["--pele-surface-alt", "var(--color-background-body)"],
  ["--pele-border", "var(--color-border-emphasized)"],
  ["--pele-accent", "var(--color-accent)"],
  ["--pele-radius", "var(--radius-element)"],
  ["--pele-font", "var(--font-family-body)"],
  ["--pele-font-mono", "var(--font-family-code)"],
];

const isFullwidthOrCjk = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x11ff) ||
  (cp >= 0x2e80 && cp <= 0x9fff) ||
  (cp >= 0xac00 && cp <= 0xd7af) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe4f) ||
  (cp >= 0xff01 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x20000 && cp <= 0x2fa1f);

const isZeroWidth = (cp: number): boolean =>
  cp === 0x00ad ||
  cp === 0xfeff ||
  (cp >= 0x0300 && cp <= 0x036f) ||
  (cp >= 0x200b && cp <= 0x200f) ||
  (cp >= 0xfe00 && cp <= 0xfe0f);

export function measureGlyphFloorWidth(text: string, size: number, style: number): number {
  if (!text || size <= 0) return 0;
  const effectiveSize = (style & 24) !== 0 ? size / 1.2 : size;
  const isMono = (style & 4) !== 0;
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 32 || isZeroWidth(cp)) continue;
    if (isFullwidthOrCjk(cp)) units += isMono ? 1.06 : 1.02;
    else if (isMono) units += 0.62;
    else if (ch === " ") units += 0.33;
    else if (WIDE_ASCII.has(ch)) units += 0.72;
    else if (ch >= "A" && ch <= "Z") units += 0.64;
    else if (NARROW_ASCII.has(ch)) units += 0.38;
    else if (COMPACT_ASCII.has(ch)) units += 0.47;
    else units += 0.58;
  }
  return units * effectiveSize * ((style & 1) !== 0 ? 1.06 : 1);
}

function resolveFont(cssVar: string, fallback: string): string {
  if (typeof window === "undefined" || !document?.documentElement) return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
  return !val || val.includes("var(") ? fallback : `${val}, ${fallback}`;
}

type Canvas2DLike = { font: string; measureText(text: string): { readonly width: number } };
let sharedCtx: Canvas2DLike | null | undefined;

function getCanvasCtx(): Canvas2DLike | null {
  if (sharedCtx !== undefined) return sharedCtx;
  try {
    sharedCtx =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1).getContext("2d")
        : typeof document !== "undefined"
          ? document.createElement("canvas").getContext("2d")
          : null;
  } catch {
    sharedCtx = null;
  }
  return sharedCtx;
}

function buildPeleRenderOptions(): RenderOptions {
  const bodyFont = resolveFont("--font-family-body", FALLBACK_BODY_FONT);
  const monoFont = resolveFont("--font-family-code", FALLBACK_MONO_FONT);
  let activeFont = "";
  return {
    responsive: false,
    fontSize: 14,
    padding: 24,
    fontFamily: bodyFont,
    fontFamilyMono: monoFont,
    measurer: {
      width(text: string, size: number, style: number): number {
        if (!text || size <= 0) return 0;
        const floor = measureGlyphFloorWidth(text, size, style);
        const ctx = getCanvasCtx();
        if (!ctx) return floor * 1.1;
        const effSize = (style & 24) !== 0 ? size / 1.2 : size;
        const spec = `${(style & 2) !== 0 ? "italic " : ""}${(style & 1) !== 0 ? "600 " : ""}${effSize}px ${(style & 4) !== 0 ? monoFont : bodyFont}`;
        let cw = 0;
        try {
          if (activeFont !== spec) {
            ctx.font = spec;
            activeFont = spec;
          }
          cw = ctx.measureText(text).width;
        } catch {
          cw = 0;
        }
        return Math.max(cw, floor) * 1.1;
      },
    },
    config: { flowchart: { wrappingWidth: 280 }, state: { wrappingWidth: 260 } },
  };
}

export const normalizeMermaidSourceForRender = (source: string): string =>
  SEQUENCE_HEADER_RE.test(source) ? source.replace(QUOTED_PARTICIPANT_RE, "$1$2$3") : source;

const stripExternalStyleImports = (svg: string): string =>
  svg.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs: string, body: string) => {
    const cleaned = body
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/@import\b[^;{}]*;?/gi, "")
      .replace(/url\(\s*(?:['"]?(?!#)[^)'"]+['"]?)\s*\)/gi, "none");
    return `<style${attrs}>${cleaned}</style>`;
  });

function formatRenderError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    const line = err.message.trim().split(/\r?\n/)[0] ?? err.message.trim();
    return line.length > 220 ? `${line.slice(0, 217)}...` : line;
  }
  return "Unable to render Mermaid diagram syntax.";
}

async function repairMermaidSource(source: string): Promise<{ fixed: string; fixCount: number }> {
  const [{ validate }, { computeFixes }, { applyEdits }] = await Promise.all([
    import("@probelabs/maid/core/router"),
    import("@probelabs/maid/core/fixes"),
    import("@probelabs/maid/core/edits"),
  ]);
  let current = source;
  let fixCount = 0;
  for (let pass = 0; pass < 5; pass += 1) {
    const edits = computeFixes(current, validate(current, { strict: false }).errors, "safe");
    if (edits.length === 0) break;
    const next = applyEdits(current, edits);
    if (next === current) break;
    fixCount += edits.length;
    current = next;
  }
  return { fixed: current, fixCount };
}

export function sanitizeMermaidSvgToFragment(
  svg: string,
  options?: MermaidSvgDisplayOptions,
): DocumentFragment {
  const fragment = DOMPurify.sanitize(stripExternalStyleImports(svg), {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "script", "iframe", "object", "embed", "image", "feImage"],
    RETURN_DOM_FRAGMENT: true,
  });

  for (const anchor of Array.from(fragment.querySelectorAll("a"))) {
    const href = (anchor.getAttribute("href") ?? anchor.getAttribute("xlink:href") ?? "").trim();
    anchor.removeAttribute("xlink:href");
    if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute("href", href);
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    } else if (!href.startsWith("#")) {
      anchor.removeAttribute("href");
    }
  }

  const svgEl = fragment.querySelector("svg");
  if (svgEl) {
    for (const [k, v] of PELE_THEME_VARS) svgEl.style.setProperty(k, v);
    if (!svgEl.hasAttribute("role")) svgEl.setAttribute("role", "img");
    if (options?.stageFill) {
      svgEl.setAttribute("preserveAspectRatio", "xMidYMid meet");
      Object.assign(svgEl.style, {
        display: "block", width: "100%", height: "100%", minWidth: "0", maxWidth: "none", margin: "0",
      });
    } else {
      svgEl.style.removeProperty("min-width");
      Object.assign(svgEl.style, {
        display: "block",
        width: "100%",
        height: "auto",
        marginInline: "auto",
        maxWidth:
          options?.maxWidthPx && options.maxWidthPx > 0 ? `${Math.round(options.maxWidthPx)}px` : "100%",
      });
    }
  }
  return fragment;
}

const MAX_RENDER_CACHE = 40;
const renderResultCache = new Map<string, Extract<MermaidRenderResult, { readonly ok: true }>>();

function readCachedRender(key: string): Extract<MermaidRenderResult, { readonly ok: true }> | undefined {
  const hit = renderResultCache.get(key);
  if (!hit) return undefined;
  renderResultCache.delete(key);
  renderResultCache.set(key, hit);
  return hit;
}

function writeCachedRender(
  key: string,
  result: Extract<MermaidRenderResult, { readonly ok: true }>,
): Extract<MermaidRenderResult, { readonly ok: true }> {
  renderResultCache.delete(key);
  renderResultCache.set(key, result);
  while (renderResultCache.size > MAX_RENDER_CACHE) {
    const oldest = renderResultCache.keys().next().value;
    if (oldest !== undefined) renderResultCache.delete(oldest);
    else break;
  }
  return result;
}

export async function renderMermaidSafe(source: string): Promise<MermaidRenderResult> {
  if (!source.trim()) return { ok: false, error: "Empty Mermaid diagram.", attemptedRepair: false };
  const normalized = normalizeMermaidSourceForRender(source);
  const cached = readCachedRender(normalized);
  if (cached) return cached;
  const opts = buildPeleRenderOptions();
  const { renderAsync } = await import("pele/lazy");
  const toOk = (
    r: { svg: string; width: number; height: number; type: string },
    repaired: boolean,
    fixCount: number,
    repairedSource?: string,
  ): Extract<MermaidRenderResult, { readonly ok: true }> => ({
    ok: true,
    svg: r.svg,
    width: r.width,
    height: r.height,
    repaired,
    fixCount,
    diagramType: r.type,
    ...(repairedSource ? { repairedSource } : {}),
  });

  try {
    return writeCachedRender(normalized, toOk(await renderAsync(normalized, opts), false, 0));
  } catch (initialErr) {
    let repaired: { fixed: string; fixCount: number };
    try {
      repaired = await repairMermaidSource(normalized);
    } catch {
      return { ok: false, error: formatRenderError(initialErr), attemptedRepair: true };
    }
    if (repaired.fixCount > 0 && repaired.fixed !== normalized) {
      try {
        return writeCachedRender(
          normalized,
          toOk(
            await renderAsync(repaired.fixed, opts),
            true,
            repaired.fixCount,
            repaired.fixed,
          ),
        );
      } catch (repairErr) {
        return { ok: false, error: formatRenderError(repairErr), attemptedRepair: true };
      }
    }
    return {
      ok: false,
      error: formatRenderError(initialErr),
      attemptedRepair: repaired.fixCount > 0,
    };
  }
}
