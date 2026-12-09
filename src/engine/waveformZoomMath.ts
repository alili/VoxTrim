export interface ZoomBlitTransform {
  scaleX: number;
  dstXCss: number;
  dstWCss: number;
}

export function computeZoomBlitTransform(params: {
  baseZoom: number;
  baseViewStartRatio: number;
  baseCacheW: number;
  targetZoom: number;
  targetViewStartRatio: number;
  viewportW: number;
}): ZoomBlitTransform {
  const safeBaseZoom = Math.max(1e-6, params.baseZoom);
  const scaleX = params.targetZoom / safeBaseZoom;
  const dstXCss =
    (params.baseViewStartRatio - params.targetViewStartRatio) *
    params.targetZoom *
    params.viewportW;
  const dstWCss = params.baseCacheW * scaleX;
  return { scaleX, dstXCss, dstWCss };
}

export function shouldRefreshInteractiveBaseCache(params: {
  baseZoom: number;
  baseViewStartRatio: number;
  baseCacheW: number;
  baseViewportW: number;
  targetZoom: number;
  targetViewStartRatio: number;
  viewportW: number;
  maxScaleDrift?: number;
}): boolean {
  const {
    baseZoom,
    baseViewStartRatio,
    baseCacheW,
    baseViewportW,
    targetZoom,
    targetViewStartRatio,
    viewportW,
    maxScaleDrift = 1.35,
  } = params;
  if (
    baseCacheW <= 0 ||
    baseViewportW <= 0 ||
    baseZoom <= 0 ||
    viewportW <= 0 ||
    baseViewportW !== viewportW
  ) {
    return true;
  }
  const ratioDrift = Math.max(targetZoom / baseZoom, baseZoom / targetZoom);
  if (ratioDrift > maxScaleDrift) {
    return true;
  }
  const cacheStart = baseViewStartRatio;
  const cacheEnd = Math.min(1, baseViewStartRatio + baseCacheW / baseViewportW / baseZoom);
  const targetStart = targetViewStartRatio;
  const targetEnd = Math.min(1, targetViewStartRatio + 1 / Math.max(1e-6, targetZoom));
  if (targetStart < cacheStart - 0.002 || targetEnd > cacheEnd + 0.002) {
    return true;
  }
  return false;
}

export function shouldUseContinuousGpuPan(params: {
  baseZoom: number;
  baseViewStartRatio: number;
  baseCacheW: number;
  baseViewportW: number;
  zoom: number;
  nextViewStartRatio: number;
  viewportW: number;
}): boolean {
  const {
    baseZoom,
    baseViewStartRatio,
    baseCacheW,
    baseViewportW,
    zoom,
    nextViewStartRatio,
    viewportW,
  } = params;
  if (
    Math.abs(baseZoom - zoom) >= 1e-4 ||
    baseViewportW <= 0 ||
    baseViewportW !== viewportW ||
    baseCacheW <= baseViewportW ||
    zoom <= 1.005
  ) {
    return false;
  }
  const span = 1 / zoom;
  const cacheSpan = (baseCacheW / baseViewportW) * span;
  const safeRightEnd = baseViewStartRatio + Math.max(0, cacheSpan - span * 1.04);
  return nextViewStartRatio >= baseViewStartRatio - 1e-6 && nextViewStartRatio <= safeRightEnd;
}
