import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';

function round2(value) {
  return Math.round(value * 100) / 100;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeRegion(region) {
  const wPct = clamp(Number(region?.wPct) || 44, 10, 140);
  const hPct = clamp(Number(region?.hPct) || 5.5, 2, 140);
  const rawX = Number.isFinite(Number(region?.xPct)) ? Number(region.xPct) : 37.5;
  const rawY = Number.isFinite(Number(region?.yPct)) ? Number(region.yPct) : 19.6;

  // 뷰포트 중심이 이미지 영역(0~100%) 밖으로 완전히 벗어나지 않도록 보정
  const centerX = clamp(rawX + wPct / 2, 0, 100);
  const centerY = clamp(rawY + hPct / 2, 0, 100);

  return {
    xPct: round2(centerX - wPct / 2),
    yPct: round2(centerY - hPct / 2),
    wPct: round2(wPct),
    hPct: round2(hPct),
  };
}

/**
 * CertificateRoiPreview.jsx
 * =====================================================================
 * 성적서 수동 매칭용 인터랙티브 현장명 영역 미리보기 컴포넌트
 * - 마우스 좌클릭 드래그로 성적서 페이지 전체를 자유롭게 이동해 새 양식의 현장명 위치를 찾을 수 있음
 * - 마우스 휠 또는 +/- 버튼으로 확대/축소 가능
 * - 드래그·확대·축소로 변경한 지정 부위는 즉시 영구 저장되어
 *   다른 페이지를 클릭하거나 다음 성적서 PDF를 열어도 변경된 위치를 계속 유지함
 */
export function CertificateRoiPreview({
  src,
  region,
  defaultRegion,
  onRegionSave,
  loading = false,
  completed = false,
  pageNum = null,
}) {
  const containerRef = useRef(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [imgSize, setImgSize] = useState({ src: '', width: 0, height: 0 });
  const [draftView, setDraftView] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const normalizedPropRegion = useMemo(() => normalizeRegion(region), [region]);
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
    view: view,
    renderedImgW: 1,
    renderedImgH: 1,
  });

  const saveTimerRef = useRef(null);
  const savedBadgeTimerRef = useRef(null);
  const onRegionSaveRef = useRef(onRegionSave);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    onRegionSaveRef.current = onRegionSave;
  }, [onRegionSave]);

  // 컨테이너 크기 추적 (ResizeObserver)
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
  }, [completed]);

  // 이미지 원본 크기 측정 (페이지 전환 시 저장된 위치 유지!)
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

  // 언마운트 시 타이머 정리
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
    const normalized = normalizeRegion(nextRegion);
    onRegionSaveRef.current?.(normalized);
    setDraftView(null);
    flashSavedBadge();
  }, [flashSavedBadge]);

  const scheduleSave = useCallback((nextRegion) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const normalized = normalizeRegion(nextRegion);
    saveTimerRef.current = setTimeout(() => {
      onRegionSaveRef.current?.(normalized);
      setDraftView(null);
      flashSavedBadge();
    }, 220);
  }, [flashSavedBadge]);

  // 현재 렌더링 치수 계산
  const layout = useMemo(() => {
    const cw = containerSize.width;
    const ch = containerSize.height;
    const iw = imgNaturalSize.width;
    const ih = imgNaturalSize.height;

    if (!cw || !ch || !iw || !ih) {
      return null;
    }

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

    return {
      left,
      top,
      renderedImgW,
      renderedImgH,
      cw,
      ch,
    };
  }, [containerSize, imgNaturalSize, view]);

  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  // 마우스 드래그 이동 (컨테이너 밖으로 나가도 부드럽게 추적 + mouseup 시 자동 영구 저장)
  useEffect(() => {
    const handleMouseMove = (e) => {
      if (!isDraggingRef.current) return;
      const dx = e.clientX - dragStartRef.current.clientX;
      const dy = e.clientY - dragStartRef.current.clientY;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        movedDuringDragRef.current = true;
      }

      const { view: startView, renderedImgW, renderedImgH } = dragStartRef.current;
      const next = normalizeRegion({
        xPct: startView.xPct - (dx / Math.max(1, renderedImgW)) * 100,
        yPct: startView.yPct - (dy / Math.max(1, renderedImgH)) * 100,
        wPct: startView.wPct,
        hPct: startView.hPct,
      });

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
  }, [commitSave]);

  // 중심 고정 확대/축소 계산 헬퍼
  const applyZoomFactor = useCallback((factor, immediateSave = false) => {
    const currentLayout = layoutRef.current;
    const cur = viewRef.current;
    if (!currentLayout) return;

    const { cw, ch, renderedImgW, renderedImgH } = currentLayout;
    const cxPct = cur.xPct + cur.wPct / 2;
    const cyPct = cur.yPct + cur.hPct / 2;

    const visWPct = (cw / Math.max(1, renderedImgW)) * 100;
    const visHPct = (ch / Math.max(1, renderedImgH)) * 100;

    const rawNextWPct = visWPct / factor;
    const clampedWPct = clamp(rawNextWPct, 10, 140);
    const effectiveRatio = clampedWPct / Math.max(0.001, visWPct);
    const nextHPct = clamp(visHPct * effectiveRatio, 2, 140);

    const next = normalizeRegion({
      xPct: cxPct - clampedWPct / 2,
      yPct: cyPct - nextHPct / 2,
      wPct: clampedWPct,
      hPct: nextHPct,
    });

    viewRef.current = next;
    setDraftView(next);
    if (immediateSave) {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      commitSave(next);
    } else {
      scheduleSave(next);
    }
  }, [commitSave, scheduleSave]);

  // 마우스 휠 확대/축소
  useEffect(() => {
    const el = containerRef.current;
    if (!el || completed) return;

    const handleWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      applyZoomFactor(factor, false);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [applyZoomFactor, completed]);

  const handleMouseDown = (e) => {
    if (e.button !== 0 || !layoutRef.current || completed) return;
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

  // 전체 폭 보기 (새 양식에서 현장명 위치를 빠르게 찾을 때 유용)
  const handleFitWide = () => {
    const currentLayout = layoutRef.current;
    const cur = viewRef.current;
    const cyPct = cur.yPct + cur.hPct / 2;

    let nextHPct = 18;
    if (currentLayout && imgNaturalSize.width > 0 && imgNaturalSize.height > 0) {
      const containerAspect = currentLayout.ch / Math.max(1, currentLayout.cw);
      const imgAspect = imgNaturalSize.width / Math.max(1, imgNaturalSize.height);
      nextHPct = clamp(100 * containerAspect * imgAspect, 8, 90);
    }

    const next = normalizeRegion({
      xPct: 0,
      yPct: clamp(cyPct - nextHPct / 2, 0, Math.max(0, 100 - nextHPct)),
      wPct: 100,
      hPct: nextHPct,
    });

    viewRef.current = next;
    commitSave(next);
  };

  // 기본 위치로 초기화
  const handleResetDefault = () => {
    const target = normalizeRegion(defaultRegion);
    viewRef.current = target;
    commitSave(target);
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
      border: '1px solid #e5e7eb',
      borderRadius: 12,
      padding: '10px 14px',
      backgroundColor: '#ffffff',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      height: 175,
      flexShrink: 0,
      boxShadow: '0 1px 3px 0 rgba(0,0,0,0.05)',
    }}>
      {/* 헤더 + 드래그/확대/저장 컨트롤 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#374151', whiteSpace: 'nowrap' }}>
            현장명 영역{pageNum ? ` (P${pageNum})` : ''}
          </span>
          {justSaved ? (
            <span style={{
              fontSize: 11,
              fontWeight: 700,
              color: '#047857',
              backgroundColor: '#d1fae5',
              border: '1px solid #a7f3d0',
              padding: '1px 7px',
              borderRadius: 999,
              whiteSpace: 'nowrap',
            }}>
              ✓ 지정 부위 저장됨
            </span>
          ) : (
            <span style={{
              fontSize: 11,
              color: '#6b7280',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
              드래그 이동 · 휠 확대/축소 (변경 시 자동 저장)
            </span>
          )}
        </div>

        {!completed && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => applyZoomFactor(0.84, true)}
              style={toolbarBtnStyle}
              title="축소 (더 넓게 보기)"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => applyZoomFactor(1.18, true)}
              style={toolbarBtnStyle}
              title="확대 (크게 보기)"
            >
              +
            </button>
            <button
              type="button"
              onClick={handleFitWide}
              style={toolbarTextBtnStyle}
              title="페이지 전체 폭으로 축소하여 현장명 위치 찾기"
            >
              전체폭
            </button>
            <button
              type="button"
              onClick={handleResetDefault}
              style={toolbarTextBtnStyle}
              title="기본 지정 위치로 되돌리기"
            >
              기본위치
            </button>
          </div>
        )}
      </div>

      {/* 인터랙티브 프리뷰 캔버스 */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        title={completed ? undefined : '마우스로 드래그하여 현장명 위치로 이동하세요. 변경된 위치는 자동 저장되어 다른 페이지에도 적용됩니다.'}
        style={{
          flex: 1,
          position: 'relative',
          backgroundColor: '#f8fafc',
          borderRadius: 8,
          border: isDragging ? '1.5px solid #2563eb' : '1px dashed #cbd5e1',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          cursor: completed ? 'default' : (isDragging ? 'grabbing' : 'grab'),
          userSelect: 'none',
        }}
      >
        {completed ? (
          <div style={{ fontSize: 13, color: '#10b981', fontWeight: 700, padding: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>🎉 모든 페이지의 현장 지정이 완료되었습니다.</span>
          </div>
        ) : src ? (
          <>
            <img
              src={src}
              alt={pageNum ? `페이지 ${pageNum} 현장명 영역` : '현장명 영역'}
              style={renderedStyle}
              draggable={false}
            />
            {!isDragging && (
              <span
                style={{
                  position: 'absolute',
                  bottom: 4,
                  right: 6,
                  zIndex: 10,
                  backgroundColor: 'rgba(255, 255, 255, 0.85)',
                  color: '#64748b',
                  fontSize: 10,
                  fontWeight: 600,
                  padding: '1px 6px',
                  borderRadius: 4,
                  pointerEvents: 'none',
                  userSelect: 'none',
                }}
              >
                ↔ 드래그로 위치 조정
              </span>
            )}
          </>
        ) : (
          <div style={{ fontSize: 12, color: '#9ca3af' }}>
            {loading ? '페이지 미리보기 렌더링 중...' : '선택된 페이지의 이미지 없음'}
          </div>
        )}
      </div>
    </div>
  );
}

const toolbarBtnStyle = {
  width: 24,
  height: 22,
  borderRadius: 5,
  border: '1px solid #d1d5db',
  backgroundColor: '#f9fafb',
  color: '#374151',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  lineHeight: 1,
};

const toolbarTextBtnStyle = {
  height: 22,
  padding: '0 7px',
  borderRadius: 5,
  border: '1px solid #d1d5db',
  backgroundColor: '#f9fafb',
  color: '#4b5563',
  cursor: 'pointer',
  fontSize: 11,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

export default CertificateRoiPreview;
