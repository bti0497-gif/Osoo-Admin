import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  DEFAULT_DEPOSIT_PREVIEW_REGIONS,
  FULL_VIEW_REGION,
  clamp,
  normalizeDepositRegion,
} from '../utils/depositPreviewConfig';

/**
 * DepositReceiptZoomPreview.jsx
 * =====================================================================
 * 입금표 매칭용 인터랙티브 확대·드래그 미리보기 컴포넌트
 * - 마우스 휠(포인터 기준 확대/축소) 및 +/- 버튼으로 글씨를 크게 확대 가능
 * - 마우스 좌클릭 드래그로 입금표 내부의 원하는 위치(보낸분/받는분, 내 통장 표시 등)로 이동
 * - 확대/이동한 위치는 은행별(국민은행/기업은행)로 자동 영구 저장되어
 *   다음 입금표로 넘어가거나 앱을 재실행해도 같은 위치를 확대해서 보여줌
 */
export function DepositReceiptZoomPreview({
  src,
  label = '입금표',
  bankType = '기업은행',
  region,
  defaultRegion,
  onRegionSave,
  emptyText = '입금표 PDF를 선택하세요',
}) {
  const containerRef = useRef(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [imgSize, setImgSize] = useState({ src: '', width: 0, height: 0 });
  const [draftView, setDraftView] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const normalizedDefault = useMemo(
    () => normalizeDepositRegion(defaultRegion, DEFAULT_DEPOSIT_PREVIEW_REGIONS[bankType] || FULL_VIEW_REGION),
    [defaultRegion, bankType]
  );

  const normalizedPropRegion = useMemo(
    () => normalizeDepositRegion(region, normalizedDefault),
    [region, normalizedDefault]
  );

  const view = draftView || normalizedPropRegion;
  const imgNaturalSize = useMemo(
    () => (src && imgSize.src === src ? { width: imgSize.width, height: imgSize.height } : { width: 0, height: 0 }),
    [src, imgSize]
  );

  const viewRef = useRef(view);
  const isDraggingRef = useRef(false);
  const movedDuringDragRef = useRef(false);
  const dragStartRef = useRef({
    clientX: 0,
    clientY: 0,
    view,
    renderedImgW: 1,
    renderedImgH: 1,
  });

  const saveTimerRef = useRef(null);
  const savedBadgeTimerRef = useRef(null);
  const onRegionSaveRef = useRef(onRegionSave);
  const bankTypeRef = useRef(bankType);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    onRegionSaveRef.current = onRegionSave;
  }, [onRegionSave]);

  useEffect(() => {
    bankTypeRef.current = bankType;
  }, [bankType]);

  // 컨테이너 크기 실시간 측정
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

  // 이미지 원본 크기 측정 (입금표 전환 시 저장된 확대 위치 그대로 유지!)
  useEffect(() => {
    if (!src) return;

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setImgSize({
        src,
        width: img.naturalWidth || 1,
        height: img.naturalHeight || 1,
      });
    };
    img.src = src;

    return () => {
      cancelled = true;
    };
  }, [src]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
    };
  }, []);

  const flashSavedBadge = useCallback(() => {
    setJustSaved(true);
    if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
    savedBadgeTimerRef.current = setTimeout(() => {
      setJustSaved(false);
    }, 1800);
  }, []);

  const commitSave = useCallback((nextRegion) => {
    const normalized = normalizeDepositRegion(nextRegion, normalizedDefault);
    onRegionSaveRef.current?.(bankTypeRef.current, normalized);
    setDraftView(null);
    flashSavedBadge();
  }, [flashSavedBadge, normalizedDefault]);

  const scheduleSave = useCallback((nextRegion) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const normalized = normalizeDepositRegion(nextRegion, normalizedDefault);
    saveTimerRef.current = setTimeout(() => {
      onRegionSaveRef.current?.(bankTypeRef.current, normalized);
      setDraftView(null);
      flashSavedBadge();
    }, 200);
  }, [flashSavedBadge, normalizedDefault]);

  // 현재 렌더링 레이아웃 계산
  const layout = useMemo(() => {
    const cw = containerSize.width;
    const ch = containerSize.height;
    const iw = imgNaturalSize.width;
    const ih = imgNaturalSize.height;

    if (!cw || !ch || !iw || !ih) {
      return null;
    }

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

    return {
      left,
      top,
      renderedImgW,
      renderedImgH,
      cw,
      ch,
      zoomPct,
    };
  }, [containerSize, imgNaturalSize, view]);

  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  // 마우스 드래그 이동 + mouseup 시 즉시 영구 저장
  useEffect(() => {
    const handleMouseMove = (e) => {
      if (!isDraggingRef.current) return;
      const dx = e.clientX - dragStartRef.current.clientX;
      const dy = e.clientY - dragStartRef.current.clientY;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        movedDuringDragRef.current = true;
      }

      const { view: startView, renderedImgW, renderedImgH } = dragStartRef.current;
      const next = normalizeDepositRegion({
        xPct: startView.xPct - (dx / Math.max(1, renderedImgW)) * 100,
        yPct: startView.yPct - (dy / Math.max(1, renderedImgH)) * 100,
        wPct: startView.wPct,
        hPct: startView.hPct,
      }, normalizedDefault);

      viewRef.current = next;
      setDraftView(next);
    };

    const handleMouseUp = () => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDragging(false);

      if (movedDuringDragRef.current) {
        movedDuringDragRef.current = false;
        commitSave(viewRef.current);
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [commitSave, normalizedDefault]);

  // 확대/축소 헬퍼 (포인터 기준 또는 중앙 기준)
  const applyZoom = useCallback((factor, immediateSave = false, anchorPoint = null) => {
    const currentLayout = layoutRef.current;
    const cur = viewRef.current;
    if (!currentLayout) return;

    const { left, top, cw, ch, renderedImgW, renderedImgH } = currentLayout;

    // 현재 화면에 실제로 보이는 이미지 영역(%) 계산
    const visX = (-left / Math.max(1, renderedImgW)) * 100;
    const visY = (-top / Math.max(1, renderedImgH)) * 100;
    const visW = (cw / Math.max(1, renderedImgW)) * 100;
    const visH = (ch / Math.max(1, renderedImgH)) * 100;

    // 확대/축소 기준점 (휠: 커서 위치, 버튼: 중앙)
    const relX = anchorPoint ? clamp(anchorPoint.x / Math.max(1, cw), 0, 1) : 0.5;
    const relY = anchorPoint ? clamp(anchorPoint.y / Math.max(1, ch), 0, 1) : 0.5;

    const anchorImgX = visX + visW * relX;
    const anchorImgY = visY + visH * relY;

    const rawNextW = visW / factor;
    const clampedW = clamp(rawNextW, 12, 120);
    const effectiveRatio = clampedW / Math.max(0.001, visW);
    const nextH = clamp(visH * effectiveRatio, 8, 120);

    // 실제 적용된 배율 비율 재계산 (최소/최대 클램프 시 튐 방지)
    const appliedW = nextH === visH * effectiveRatio ? clampedW : clamp(visW * (nextH / Math.max(0.001, visH)), 12, 120);

    const next = normalizeDepositRegion({
      xPct: anchorImgX - appliedW * relX,
      yPct: anchorImgY - nextH * relY,
      wPct: appliedW,
      hPct: nextH,
    }, cur);

    viewRef.current = next;
    setDraftView(next);
    if (immediateSave) {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      commitSave(next);
    } else {
      scheduleSave(next);
    }
  }, [commitSave, scheduleSave]);

  // 마우스 휠 확대/축소 (포인터 위치 기준)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !src) return;

    const handleWheel = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      applyZoom(factor, false, {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [applyZoom, src]);

  const handleMouseDown = (e) => {
    if (e.button !== 0 || !layoutRef.current || !src) return;
    e.preventDefault();
    isDraggingRef.current = true;
    movedDuringDragRef.current = false;
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      view: viewRef.current,
      renderedImgW: layoutRef.current.renderedImgW,
      renderedImgH: layoutRef.current.renderedImgH,
    };
    setIsDragging(true);
  };

  const handleFitAll = () => {
    viewRef.current = FULL_VIEW_REGION;
    commitSave(FULL_VIEW_REGION);
  };

  const handleResetDefault = () => {
    viewRef.current = normalizedDefault;
    commitSave(normalizedDefault);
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
      padding: '10px 12px',
      borderBottom: '1.5px solid #e2e8f0',
      background: '#ffffff',
      height: '245px',
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      boxSizing: 'border-box',
      flexShrink: 0,
    }}>
      {/* 헤더 + 확대/축소/저장 컨트롤 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
          <span style={{ fontSize: '11px', color: '#475569', fontWeight: 800, whiteSpace: 'nowrap' }}>
            🧾 {label} 미리보기
          </span>
          {src && (
            <span style={{
              fontSize: '10px',
              fontWeight: 700,
              color: bankType === '국민은행' ? '#7c3aed' : '#2563eb',
              background: bankType === '국민은행' ? '#f5f3ff' : '#eff6ff',
              padding: '1px 6px',
              borderRadius: '999px',
              whiteSpace: 'nowrap',
            }}>
              {bankType}
            </span>
          )}
          {justSaved ? (
            <span style={{
              fontSize: '10px',
              fontWeight: 700,
              color: '#047857',
              background: '#d1fae5',
              border: '1px solid #a7f3d0',
              padding: '1px 7px',
              borderRadius: '999px',
              whiteSpace: 'nowrap',
            }}>
              ✓ 확대 위치 저장됨
            </span>
          ) : src ? (
            <span style={{
              fontSize: '10px',
              color: '#94a3b8',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
              휠 확대 · 드래그 이동 (다음 입금표 자동 유지)
            </span>
          ) : null}
        </div>

        {src && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
            {layout && (
              <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', minWidth: '34px', textAlign: 'right', marginRight: '2px' }}>
                {layout.zoomPct}%
              </span>
            )}
            <button
              type="button"
              onClick={() => applyZoom(0.8, true)}
              style={zoomBtnStyle}
              title="축소"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => applyZoom(1.25, true)}
              style={zoomBtnStyle}
              title="확대"
            >
              +
            </button>
            <button
              type="button"
              onClick={handleFitAll}
              style={textBtnStyle}
              title="입금표 전체 보기"
            >
              전체
            </button>
            <button
              type="button"
              onClick={handleResetDefault}
              style={textBtnStyle}
              title={`${bankType} 기본 확대 위치로 복원`}
            >
              기본위치
            </button>
          </div>
        )}
      </div>

      {/* 인터랙티브 확대/드래그 캔버스 */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        title={src ? '마우스 휠로 확대/축소하고 드래그로 위치를 맞추면 다음 입금표에도 같은 위치가 유지됩니다.' : undefined}
        style={{
          flex: 1,
          position: 'relative',
          background: '#f0fdf4',
          borderRadius: '6px',
          border: isDragging ? '1.5px solid #16a34a' : '1px dashed #86efac',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          color: '#15803d',
          fontWeight: 700,
          fontSize: '13px',
          cursor: src ? (isDragging ? 'grabbing' : 'grab') : 'default',
          userSelect: 'none',
        }}
      >
        {src ? (
          <>
            <img
              src={src}
              alt={label}
              style={renderedStyle}
              draggable={false}
            />
            {!isDragging && (
              <span style={{
                position: 'absolute',
                bottom: '4px',
                right: '6px',
                zIndex: 10,
                background: 'rgba(255, 255, 255, 0.88)',
                color: '#475569',
                fontSize: '10px',
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: '4px',
                pointerEvents: 'none',
                userSelect: 'none',
                boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
              }}>
                🔍 휠 확대 · ↔ 드래그 이동
              </span>
            )}
          </>
        ) : (
          <span>{emptyText}</span>
        )}
      </div>
    </div>
  );
}

const zoomBtnStyle = {
  width: '24px',
  height: '22px',
  borderRadius: '5px',
  border: '1px solid #cbd5e1',
  background: '#f8fafc',
  color: '#334155',
  cursor: 'pointer',
  fontSize: '13px',
  fontWeight: 800,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  lineHeight: 1,
};

const textBtnStyle = {
  height: '22px',
  padding: '0 7px',
  borderRadius: '5px',
  border: '1px solid #cbd5e1',
  background: '#f8fafc',
  color: '#475569',
  cursor: 'pointer',
  fontSize: '10px',
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

export default DepositReceiptZoomPreview;
