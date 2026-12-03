const PAN_KEYS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [56, 0],
  ArrowRight: [-56, 0],
  ArrowUp: [0, 56],
  ArrowDown: [0, -56],
};
const fmtVb = (n: number) => String(Math.round(n * 100) / 100);
const clampAxis = (pos: number, nat: number, view: number) => {
  const pad = view >= nat ? 0 : Math.min(48, (nat - view) * 0.5);
  return Math.min(view >= nat ? 0 : nat - view + pad, Math.max(view >= nat ? nat - view : -pad, pos));
};

function getStageBox(host: HTMLElement, svg: SVGSVGElement) {
  const r = svg.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) return r;
  const winW = typeof window !== "undefined" ? window.innerWidth : 0;
  const winH = typeof window !== "undefined" ? window.innerHeight : 0;
  const w = host.clientWidth || (winW > 0 ? Math.min(Math.round(winW * 0.96), 1520) - 32 : 1200);
  const h = host.clientHeight || (winH > 0 ? Math.round(winH * 0.78) : 640);
  return { left: r.left, top: r.top, width: Math.max(240, w), height: Math.max(200, h) };
}

const baseUnits = (natW: number, natH: number, boxW: number, boxH: number) =>
  Math.max(0.8, natW / Math.max(160, boxW - 48), natH / Math.max(140, boxH - 48));

export function bindDiagramStage(
  host: HTMLElement,
  svg: SVGSVGElement,
  natW: number,
  natH: number,
  setIsZoomed: (z: boolean) => void,
) {
  Object.assign(host.style, { overflow: "hidden", touchAction: "none", userSelect: "none" });
  const cam = { zoom: 1, vbX: 0, vbY: 0, vbW: natW, vbH: natH, base: 1 };
  const sync = () =>
    svg.setAttribute("viewBox", `${fmtVb(cam.vbX)} ${fmtVb(cam.vbY)} ${fmtVb(cam.vbW)} ${fmtVb(cam.vbH)}`);
  const resetToFit = () => {
    const box = getStageBox(host, svg);
    const base = baseUnits(natW, natH, box.width, box.height);
    const vbW = box.width * base;
    const vbH = box.height * base;
    Object.assign(cam, { zoom: 1, base, vbW, vbH, vbX: (natW - vbW) / 2, vbY: (natH - vbH) / 2 });
    sync();
    svg.style.cursor = "zoom-in";
    setIsZoomed(false);
  };
  const zoomAt = (target: number, clientX?: number, clientY?: number) => {
    const box = getStageBox(host, svg);
    cam.base = baseUnits(natW, natH, box.width, box.height);
    const nextZoom = Math.min(Math.max(4, cam.base * 4), Math.max(1, target));
    if (nextZoom <= 1.01) return resetToFit();
    const px = clientX !== undefined ? clientX - box.left : box.width / 2;
    const py = clientY !== undefined ? clientY - box.top : box.height / 2;
    const curU = cam.vbW / box.width;
    const nextU = cam.base / nextZoom;
    const vbW = box.width * nextU;
    const vbH = box.height * nextU;
    Object.assign(cam, {
      zoom: nextZoom,
      vbW,
      vbH,
      vbX: clampAxis(cam.vbX + px * (curU - nextU), natW, vbW),
      vbY: clampAxis(cam.vbY + py * (curU - nextU), natH, vbH),
    });
    sync();
    svg.style.cursor = "grab";
    setIsZoomed(true);
  };
  const panBy = (dx: number, dy: number) => {
    if (cam.zoom <= 1.01) return;
    const curU = cam.vbW / getStageBox(host, svg).width;
    cam.vbX = clampAxis(cam.vbX - dx * curU, natW, cam.vbW);
    cam.vbY = clampAxis(cam.vbY - dy * curU, natH, cam.vbH);
    sync();
  };
  resetToFit();
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  let dragDist = 0;
  const pinch = () => {
    const [p0, p1] = [...pointers.values()];
    return p0 && p1
      ? { dist: Math.hypot(p1.x - p0.x, p1.y - p0.y), x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
      : null;
  };
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  host.addEventListener("wheel", (e) => {
    e.preventDefault();
    const raw = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
    const d = Math.max(-180, Math.min(180, raw));
    if (d !== 0) zoomAt(cam.zoom * 2 ** (-d * 0.003), e.clientX, e.clientY);
  }, { passive: false, signal: ac.signal });
  host.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragDist = 0;
    if (pointers.size === 2) pinchDist = pinch()?.dist ?? 0;
    if (pointers.size === 2 || cam.zoom > 1.01) {
      host.setPointerCapture?.(e.pointerId);
      svg.style.cursor = "grabbing";
    }
  }, sig);
  host.addEventListener("pointermove", (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    if (pointers.size === 2) {
      const before = pinch();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = pinch();
      if (before && after && pinchDist > 0 && after.dist > 0) {
        zoomAt(cam.zoom * (after.dist / before.dist), after.x, after.y);
        panBy(after.x - before.x, after.y - before.y);
        pinchDist = after.dist;
      }
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (cam.zoom <= 1.01) return;
    dragDist += Math.hypot(dx, dy);
    if (dragDist >= 3) {
      svg.style.cursor = "grabbing";
      panBy(dx, dy);
    }
  }, sig);
  const onPointerEnd = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    host.releasePointerCapture?.(e.pointerId);
    pinchDist = 0;
    if (pointers.size === 0) svg.style.cursor = cam.zoom > 1.01 ? "grab" : "zoom-in";
  };
  host.addEventListener("pointerup", onPointerEnd, sig);
  host.addEventListener("pointercancel", onPointerEnd, sig);
  host.addEventListener("dblclick", (e) => {
    e.preventDefault();
    if (cam.zoom > 1.02) resetToFit();
    else zoomAt(Math.max(2.2, cam.base * 1.15), e.clientX, e.clientY);
  }, sig);
  window.addEventListener("keydown", (e) => {
    const t = e.target;
    const inField = t instanceof HTMLElement &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    if (inField || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomAt(cam.zoom * 1.25);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomAt(cam.zoom / 1.25);
    } else if (e.key === "0") {
      e.preventDefault();
      resetToFit();
    } else if (cam.zoom > 1.01 && PAN_KEYS[e.key]) {
      e.preventDefault();
      panBy(PAN_KEYS[e.key][0], PAN_KEYS[e.key][1]);
    }
  }, sig);
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => zoomAt(cam.zoom)) : null;
  ro?.observe(host);
  return {
    resetToFit,
    cleanup: () => {
      ro?.disconnect();
      ac.abort();
      for (const prop of ["overflow", "touch-action", "user-select"]) host.style.removeProperty(prop);
    },
  };
}
