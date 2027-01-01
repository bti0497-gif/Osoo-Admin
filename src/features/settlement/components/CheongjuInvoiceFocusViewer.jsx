import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';

// 국세청 표준 전자세금계산서: 하단 절반(작성일자·공급가액·세액·품목·수량·단가·합계금액) 집중 기본 영역
const FOCUS_AMOUNT_REGION = { xPct: 0, yPct: 48, wPct: 100, hPct: 50 };
const FULL_INVOICE_REGION = { xPct: 0, yPct: 0, wPct: 100, hPct: 100 };

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function normalizeRegion(region) {
  const wPct = clamp(Number(region?.wPct) || 100, 15, 120);
  const hPct = clamp(Number(region?.hPct) || 50, 12, 120);
  const rawX = Number.isFinite(Number(region?.xPct)) ? Number(region.xPct) : 0;
  const rawY = Number.isFinite(Number(region?.yPct)) ? Number(region.yPct) : 48;
  const cx = clamp(rawX + wPct / 2, 0, 100);
  const cy = clamp(rawY + hPct / 2, 0, 100);
  return {
    xPct: round2(cx - wPct / 2),
    yPct: round2(cy - hPct / 2),
    wPct: round2(wPct),
    hPct: round2(hPct),
  };
}

/**
 * 청주 거래명세서 작성 시 해당 월 전자세금계산서의
 * 작성일자·공급가액·품목/수량 부분을 확대·드래그해서 보고 입력할 수 있는 뷰어
 */
export function CheongjuInvoiceFocusViewer({ src, fileName, loading = false, vendorLabel = '' }) {
  const containerRef = useRef(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [imgSize, setImgSize] = useState({ src: '', width: 0, height: 0 });
  const [view, setView] = useState(FOCUS_AMOUNT_REGION);
  const [isDragging, setIsDragging] = useState(false);

  const imgNaturalSize = useMemo(
    () => (src && imgSize.src === src ? { width: imgSize.width, height: imgSize.height } : { width: 0, height: 0 }),
    [src, imgSize]
  );

  const viewRef = useRef(view);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({
    clientX: 0,
    clientY: 0,
    view,
    renderedImgW: 1,
    renderedImgH: 1,
  });

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setContainerSize({ width, height });
        }
      }
    });

    ro.observe(el);
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setContainerSize({ width: rect.width, height: rect.height });
    }
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setImgSize({ src, width: img.naturalWidth || 1, height: img.naturalHeight || 1 });
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  const layout = useMemo(() => {
    const cw = containerSize.width;
    const ch = containerSize.height;
    const iw = imgNaturalSize.width;
    const ih = imgNaturalSize.height;
    if (!cw || !ch || !iw || !ih) return null;

    const fitScale = Math.min(cw / iw, ch / ih);
    const roiW = Math.max(1, (view.wPct / 100) * iw);
    const roiH = Math.max(1, (view.hPct / 100) * ih);
    const scale = Math.min(cw / roiW, ch / roiH);

    const renderedImgW = iw * scale;
    const renderedImgH = ih * scale;

    const roiRenderedX = (view.xPct / 100) * renderedImgW;
    const roiRenderedY = (view.yPct / 100) * renderedImgH;
    const roiRenderedW = (view.wPct / 100) * renderedImgW;
    const roiRenderedH = (view.hPct / 100) * renderedImgH;

    const left = (cw - roiRenderedW) / 2 - roiRenderedX;
    const top = (ch - roiRenderedH) / 2 - roiRenderedY;
    const zoomPct = Math.round((scale / Math.max(0.0001, fitScale)) * 100);

    return { left, top, renderedImgW, renderedImgH, cw, ch, zoomPct };
  }, [containerSize, imgNaturalSize, view]);

  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  useEffect(() => {
    const handleMouseMove = (e) => {
      if (!isDraggingRef.current) return;
      const dx = e.clientX - dragStartRef.current.clientX;
      const dy = e.clientY - dragStartRef.current.clientY;
      const { view: startView, renderedImgW, renderedImgH } = dragStartRef.current;
      const next = normalizeRegion({
        xPct: startView.xPct - (dx / Math.max(1, renderedImgW)) * 100,
        yPct: startView.yPct - (dy / Math.max(1, renderedImgH)) * 100,
        wPct: startView.wPct,
        hPct: startView.hPct,
      });
      viewRef.current = next;
      setView(next);
    };

    const handleMouseUp = () => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDragging(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const applyZoom = useCallback((factor, anchorPoint = null) => {
    const currentLayout = layoutRef.current;
    if (!currentLayout) return;
    const { left, top, cw, ch, renderedImgW, renderedImgH } = currentLayout;

    const visX = (-left / Math.max(1, renderedImgW)) * 100;
    const visY = (-top / Math.max(1, renderedImgH)) * 100;
    const visW = (cw / Math.max(1, renderedImgW)) * 100;
    const visH = (ch / Math.max(1, renderedImgH)) * 100;

    const relX = anchorPoint ? clamp(anchorPoint.x / Math.max(1, cw), 0, 1) : 0.5;
    const relY = anchorPoint ? clamp(anchorPoint.y / Math.max(1, ch), 0, 1) : 0.5;
    const anchorImgX = visX + visW * relX;
    const anchorImgY = visY + visH * relY;

    const rawNextW = visW / factor;
    const clampedW = clamp(rawNextW, 15, 120);
    const ratio = clampedW / Math.max(0.001, visW);
    const nextH = clamp(visH * ratio, 12, 120);
    const appliedW = nextH === visH * ratio ? clampedW : clamp(visW * (nextH / Math.max(0.001, visH)), 15, 120);

    const next = normalizeRegion({
      xPct: anchorImgX - appliedW * relX,
      yPct: anchorImgY - nextH * relY,
      wPct: appliedW,
      hPct: nextH,
    });
    viewRef.current = next;
    setView(next);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !src) return;

    const handleWheel = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      applyZoom(factor, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [applyZoom, src]);

  const handleMouseDown = (e) => {
    if (e.button !== 0 || !layoutRef.current || !src) return;
    e.preventDefault();
    isDraggingRef.current = true;
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      view: viewRef.current,
      renderedImgW: layoutRef.current.renderedImgW,
      renderedImgH: layoutRef.current.renderedImgH,
    };
    setIsDragging(true);
  };

  const renderedStyle = layout
    ? {
        position: 'absolute',
        left: `${layout.left}px`,
        top: `${layout.top}px`,
        width: `${layout.renderedImgW}px`,
        height: `${layout.renderedImgH}px`,
        maxWidth: 'none',
        maxHeight: 'none',
        userSelect: 'none',
        pointerEvents: 'none',
        imageRendering: 'auto',
      }
    : { display: 'none' };

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      minHeight: '360px',
      border: '1px solid #cbd5e1',
      borderRadius: '10px',
      background: '#ffffff',
      overflow: 'hidden',
    }}>
      {/* 헤더 + 확대/집중 컨트롤 */}
      <div style={{
        padding: '8px 12px',
        background: '#f8fafc',
        borderBottom: '1px solid #e2e8f0',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        flexShrink: 0,
      }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            🧾 참고 계산서 ({vendorLabel})
          </div>
          {fileName && (
            <div style={{ fontSize: '10px', color: '#64748b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={fileName}>
              {fileName}
            </div>
          )}
        </div>

        {src && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
            {layout && (
              <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', minWidth: '34px', textAlign: 'right' }}>
                {layout.zoomPct}%
              </span>
            )}
            <button type="button" onClick={() => applyZoom(0.82)} style={ctrlBtnStyle} title="축소">−</button>
            <button type="button" onClick={() => applyZoom(1.22)} style={ctrlBtnStyle} title="확대">+</button>
            <button
              type="button"
              onClick={() => { viewRef.current = FOCUS_AMOUNT_REGION; setView(FOCUS_AMOUNT_REGION); }}
              style={ctrlTextBtnStyle}
              title="작성일자·금액·품목 영역 확대 보기"
            >
              금액·날짜
            </button>
            <button
              type="button"
              onClick={() => { viewRef.current = FULL_INVOICE_REGION; setView(FULL_INVOICE_REGION); }}
              style={ctrlTextBtnStyle}
              title="계산서 전체 보기"
            >
              전체
            </button>
          </div>
        )}
      </div>

      {/* 계산서 이미지 캔버스 */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        style={{
          flex: 1,
          position: 'relative',
          background: '#f1f5f9',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: src ? (isDragging ? 'grabbing' : 'grab') : 'default',
          userSelect: 'none',
        }}
      >
        {loading ? (
          <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 600 }}>계산서 불러오는 중...</div>
        ) : src ? (
          <>
            <img src={src} alt={fileName || '참고 계산서'} style={renderedStyle} draggable={false} />
            {!isDragging && (
              <span style={{
                position: 'absolute',
                bottom: '6px',
                right: '8px',
                zIndex: 10,
                background: 'rgba(15, 23, 42, 0.72)',
                color: '#ffffff',
                fontSize: '10px',
                fontWeight: 600,
                padding: '2px 7px',
                borderRadius: '4px',
                pointerEvents: 'none',
              }}>
                🔍 휠 확대 · ↔ 드래그 이동
              </span>
            )}
          </>
        ) : (
          <div style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontSize: '12px', lineHeight: 1.6 }}>
            <div style={{ fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
              해당 월의 청주 계산서를 찾지 못했습니다.
            </div>
            <div>
              계산서 관리에서 먼저 매칭·전송하시거나,<br />
              오른쪽에 날짜·금액을 직접 입력해 명세서를 생성할 수 있습니다.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const ctrlBtnStyle = {
  width: '24px',
  height: '22px',
  borderRadius: '4px',
  border: '1px solid #cbd5e1',
  background: '#ffffff',
  color: '#334155',
  fontSize: '13px',
  fontWeight: 800,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
};

const ctrlTextBtnStyle = {
  height: '22px',
  padding: '0 7px',
  borderRadius: '4px',
  border: '1px solid #cbd5e1',
  background: '#ffffff',
  color: '#475569',
  fontSize: '10px',
  fontWeight: 700,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

export default CheongjuInvoiceFocusViewer;
