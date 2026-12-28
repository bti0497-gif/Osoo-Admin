import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { PdfDropZone } from './PdfDropZone';
import { PageThumbnailPanel } from './PageThumbnailPanel';
import { CertificateRoiPreview } from './CertificateRoiPreview';
import { DateSelector } from './DateSelector';
import { DocTypeSelector } from './DocTypeSelector';
import { FileNameEditor } from './FileNameEditor';
import { CompletionSummary } from './CompletionSummary';
import { useSiteMaster } from '../../hooks/useSiteMaster';
import { usePdfLoader } from '../hooks/usePdfLoader';
import { useManualMatching } from '../hooks/useManualMatching';
import { extractDatesFromFileName, generateFileName } from '../utils/namingRules';
import { usePdfTemplate, DEFAULT_LOCATION_VIEWPORT } from '../viewmodels/usePdfTemplate';
import { getApiBase } from '../../../../core/api/serverConfig';

function toBase64Utf8(value) {
  return btoa(encodeURIComponent(String(value || '')).replace(/%([0-9A-F]{2})/g, (_, p1) => String.fromCharCode(parseInt(p1, 16))));
}

export function ManualMatchingView() {
  const { siteMaster } = useSiteMaster();
  const {
    pdfDocument,
    pages,
    setPages,
    pdfProgress,
    loadPdf,
    generatePagePreview,
    generateAllThumbnails,
    reset: resetPdfLoader,
  } = usePdfLoader();

  const matching = useManualMatching(siteMaster);

  const [isDragging, setIsDragging] = useState(false);
  const [pdfFile, setPdfFile] = useState(null);

  // 실시간 필터 검색어 및 되돌릴 현장 선택 상태
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMatchedSiteId, setSelectedMatchedSiteId] = useState(null);

  const { globalBoxes, updateBoxes } = usePdfTemplate();

  // 검색어를 반영한 남은 현장 필터링 (가나다 순 정렬 추가)
  const filteredAvailableList = useMemo(() => {
    const list = siteMaster.filter(s => matching.availableSites.has(s.id));
    const sortedList = [...list].sort((a, b) => a.site_name.localeCompare(b.site_name, 'ko'));
    if (!searchTerm) return sortedList;
    const term = searchTerm.toLowerCase();
    return sortedList.filter(s => s.site_name.toLowerCase().includes(term));
  }, [searchTerm, matching.availableSites, siteMaster]);

  // 지정 완료 현장 정보 및 페이지 번호 쌍 구하기 (오른쪽 리스트뷰용)
  const matchedPageList = useMemo(() => {
    const list = [];
    pages.forEach(p => {
      if (p.status === 'matched') {
        const site = siteMaster.find(s => s.site_name === p.matchedSite);
        if (site) {
          list.push({
            pageNum: p.pageNum,
            pageIndex: p.pageIndex,
            siteId: site.id,
            siteName: p.matchedSite
          });
        }
      }
    });
    return list.sort((a, b) => a.pageNum - b.pageNum);
  }, [pages, siteMaster]);

  // 모든 매칭 대상 페이지가 완료되었는지 여부
  const isAllMatched = useMemo(() => {
    const targetPages = matching.startFromFirstPage ? pages : pages.slice(1);
    return targetPages.length > 0 && targetPages.every(p => p.status === 'matched');
  }, [pages, matching.startFromFirstPage]);

  // 현재 미리보기를 보여줄 대상 페이지 인덱스
  const activePreviewPageIndex = useMemo(() => {
    if (selectedMatchedSiteId !== null) {
      const siteName = siteMaster.find(s => s.id === selectedMatchedSiteId)?.site_name;
      const pg = pages.find(p => p.matchedSite === siteName);
      return pg ? pg.pageIndex : null;
    }
    if (isAllMatched) {
      return null;
    }
    return pages[matching.currentPageIndex] ? matching.currentPageIndex : null;
  }, [selectedMatchedSiteId, pages, matching.currentPageIndex, isAllMatched, siteMaster]);

  const activePreviewPage = activePreviewPageIndex !== null ? pages[activePreviewPageIndex] : null;
  const activePreviewImage = activePreviewPage?.previewImage || null;

  // 저장된 현장명 ROI 뷰포트 계산 (locationViewport 우선, 없으면 기존 location 박스 기반 자동 환산)
  const currentLocationViewport = useMemo(() => {
    const savedVp = globalBoxes?.locationViewport;
    if (
      savedVp &&
      Number.isFinite(Number(savedVp.xPct)) &&
      Number.isFinite(Number(savedVp.yPct)) &&
      Number(savedVp.wPct) > 0 &&
      Number(savedVp.hPct) > 0
    ) {
      return {
        xPct: Number(savedVp.xPct),
        yPct: Number(savedVp.yPct),
        wPct: Number(savedVp.wPct),
        hPct: Number(savedVp.hPct),
      };
    }

    const loc = globalBoxes?.location;
    if (loc && Number(loc.width) > 0 && Number(loc.height) > 0) {
      const pageW = activePreviewPage?.viewport?.width || 595.28;
      const pageH = activePreviewPage?.viewport?.height || 841.89;
      return {
        xPct: Math.max(0, ((Number(loc.x) - 6) / pageW) * 100),
        yPct: Math.max(0, ((Number(loc.y) - 6) / pageH) * 100),
        wPct: Math.min(100, ((Number(loc.width) + 12) / pageW) * 100),
        hPct: Math.min(100, Math.max(5.5, ((Number(loc.height) + 16) / pageH) * 100)),
      };
    }

    return DEFAULT_LOCATION_VIEWPORT;
  }, [globalBoxes, activePreviewPage?.viewport?.width, activePreviewPage?.viewport?.height]);

  // 드래그·확대/축소로 변경된 지정 부위를 영구 저장 (다른 페이지 이동 및 앱 재실행 시에도 유지)
  const handleSaveLocationRegion = useCallback((nextViewport) => {
    const pageW = activePreviewPage?.viewport?.width || 595.28;
    const pageH = activePreviewPage?.viewport?.height || 841.89;
    const syncedLocationBox = {
      x: Math.round(((nextViewport.xPct / 100) * pageW) * 100) / 100,
      y: Math.round(((nextViewport.yPct / 100) * pageH) * 100) / 100,
      width: Math.round(((nextViewport.wPct / 100) * pageW) * 100) / 100,
      height: Math.round(((nextViewport.hPct / 100) * pageH) * 100) / 100,
    };

    updateBoxes({
      locationViewport: nextViewport,
      location: syncedLocationBox,
    });
  }, [activePreviewPage?.viewport?.width, activePreviewPage?.viewport?.height, updateBoxes]);

  // 현재 편집 대상 페이지 (지정완료 선택 중이면 해당 페이지, 아니면 현재 작업 대상 페이지)
  const activePageForName = useMemo(() => {
    if (selectedMatchedSiteId !== null) {
      const siteName = siteMaster.find(s => s.id === selectedMatchedSiteId)?.site_name;
      return pages.find(p => p.matchedSite === siteName);
    }
    return pages[matching.currentPageIndex];
  }, [selectedMatchedSiteId, pages, matching.currentPageIndex, siteMaster]);

  // 파일명 에디터에 보일 현재 파일명 계산
  const currentFileNameValue = activePageForName?.customFileName || matching.customFileName || '';

  const { initSiteMaster } = matching;

  // 현장 마스터 초기화
  useEffect(() => {
    initSiteMaster();
  }, [siteMaster, initSiteMaster]);

  // =========================================================================
  // 현재 활성 페이지 및 다음 페이지 고해상도 미리보기 이미지 지연 생성
  // (generatePagePreview 내부에서 setPages를 1회만 호출하여 레이스 컨디션 방지)
  // =========================================================================
  useEffect(() => {
    let active = true;

    const loadPreviewForActivePage = async () => {
      if (activePreviewPageIndex === null || pages.length === 0 || !pages[activePreviewPageIndex]) {
        return;
      }

      if (!pages[activePreviewPageIndex].previewImage) {
        try {
          await generatePagePreview(activePreviewPageIndex, pages);
        } catch (err) {
          console.error('[ManualMatchingView] 페이지 미리보기 생성 중 예외 발생:', err);
        }
      }

      // 다음 페이지 1장을 미리 백그라운드 렌더링하여 페이지 전환 체감 속도 개선
      const nextIndex = activePreviewPageIndex + 1;
      if (active && pages[nextIndex] && !pages[nextIndex].previewImage) {
        try {
          await generatePagePreview(nextIndex, pages);
        } catch {
          // 백그라운드 프리패치 실패는 무시
        }
      }
    };

    loadPreviewForActivePage();

    return () => {
      active = false;
    };
  }, [activePreviewPageIndex, pages, generatePagePreview]);

  // PDF 업로드 핸들러
  const handlePdfDrop = async (file) => {
    console.log('[ManualMatchingView] handlePdfDrop 호출됨:', file);
    try {
      try {
        const encoded = toBase64Utf8(file.name);
        const dupRes = await fetch(`${getApiBase()}/api/certificates/check-duplicate-pdf?pdfNameB64=${encodeURIComponent(encoded)}`, {
          headers: { 'x-user-role': 'super_admin', 'x-user-name': 'admin' },
        }).then(r => r.ok ? r.json() : null).catch(() => null);

        if (dupRes?.exists) {
          const proceed = window.confirm(`같은 파일('${file.name}')이 이미 등록되어 있습니다.\n재매칭하시겠습니까?`);
          if (!proceed) {
            return; // 취소 시 건너뜀 (로드하지 않음)
          }
        }
      } catch {
        // 중복 검사 실패 시 무시하고 진행
      }

      setPdfFile(file);
      matching.goToPage(0);
      matching.selectSite(null);

      // PDF 로드
      console.log('[ManualMatchingView] PDF 로드 시작...');
      const loadedPages = await loadPdf(file);
      console.log('[ManualMatchingView] PDF 로드 완료:', loadedPages);

      if (!loadedPages || loadedPages.length === 0) {
        throw new Error('PDF 페이지 로드 실패');
      }

      // 모든 썸네일 생성
      console.log('[ManualMatchingView] 썸네일 생성 시작...');
      await generateAllThumbnails(loadedPages);
      console.log('[ManualMatchingView] 썸네일 생성 완료');


      // 파일명에서 날짜 추출
      let targetDate = 'YYYYMMDD';
      const dates = extractDatesFromFileName(file.name);
      if (dates.length > 0) {
        targetDate = dates[0];
        matching.setSelectedDate(targetDate);
      }

      // 파일명 미리보기 생성 (기본 라디오 선택값 매칭)
      const prefix = matching.selectedPrefix || 'mlss';
      const defaultFileName = generateFileName(prefix, targetDate, '현장명');
      matching.setCustomFileName(defaultFileName);

      // 기본 시작 페이지 설정 (2페이지부터 시작이 디폴트이면 index: 1, 단 총 페이지가 1장이면 index: 0)
      const initialPageIndex = matching.startFromFirstPage ? 0 : 1;
      matching.goToPage(initialPageIndex < loadedPages.length ? initialPageIndex : 0);

      // 매칭 단계로 이동
      matching.setStep('matching');
      console.log('[ManualMatchingView] 매칭 단계로 이동 완료');

      // 이전 전송 실패한 백업 작업 복원 검사
      const savedTaskStr = localStorage.getItem('osoo_manual_matching_pending_task');
      if (savedTaskStr) {
        try {
          const savedTask = JSON.parse(savedTaskStr);
          if (savedTask.pdfFileName === file.name) {
            if (window.confirm('이전에 전송 실패로 중단되었던 수동 매칭 작업 내역이 존재합니다. 그대로 복원하시겠습니까?')) {
              // 1. 페이지 매칭 상태 복원
              setPages(prev => {
                return prev.map(p => {
                  const savedPage = savedTask.pages.find(sp => sp.pageIndex === p.pageIndex);
                  if (savedPage) {
                    return {
                      ...p,
                      matchedSite: savedPage.matchedSite,
                      status: savedPage.status,
                      customFileName: savedPage.customFileName
                    };
                  }
                  return p;
                });
              });

              // 2. 훅 내부의 남은/지정 완료 목록 정밀 동기화
              const available = new Set(siteMaster.map(s => s.id));
              const used = new Set();
              savedTask.pages.forEach(sp => {
                if (sp.status === 'matched') {
                  const site = siteMaster.find(s => s.site_name === sp.matchedSite);
                  if (site) {
                    available.delete(site.id);
                    used.add(site.id);
                  }
                }
              });
              matching.setAvailableSites(available);
              matching.setUsedSites(used);
              
              // 3. 날짜 및 파일명 설정 복원
              if (savedTask.selectedDate) {
                matching.setSelectedDate(savedTask.selectedDate);
              }
              if (savedTask.customFileName) {
                matching.setCustomFileName(savedTask.customFileName);
              }

              console.log('[ManualMatchingView] 수동 매칭 데이터 백업 복원 성공');
            }
          }
        } catch (restoreErr) {
          console.error('[ManualMatchingView] 백업 복원 실패:', restoreErr);
        }
      }

    } catch (err) {
      console.error('[ManualMatchingView] 오류:', err);
      alert('PDF 파일 로드 중 오류가 발생했습니다: ' + err.message);
    }
  };

  // 현장 선택 지정 핸들러 (원클릭 매칭)
  const handleAssignSite = (siteId) => {
    matching.assignSite(siteId, pages, setPages, pdfFile?.name);
  };

  // 지정 매칭 취소 핸들러 (되돌리기)
  const handleUndoMatch = () => {
    matching.undoMatch(selectedMatchedSiteId, pages, setPages);
    setSelectedMatchedSiteId(null);
  };

  // 날짜 변경 핸들러 (파일명 일괄 연동)
  const handleDateChange = (newDate) => {
    matching.setSelectedDate(newDate);

    // 이미 생성된 파일명들의 날짜를 일괄 교체
    setPages((prev) =>
      prev.map((p) => {
        if (!p.customFileName) return p;
        const parts = p.customFileName.split('_');
        if (parts.length >= 3) {
          parts[1] = newDate;
          return { ...p, customFileName: parts.join('_') };
        }
        return p;
      })
    );

    if (matching.customFileName) {
      const parts = matching.customFileName.split('_');
      if (parts.length >= 3) {
        parts[1] = newDate;
        matching.setCustomFileName(parts.join('_'));
      }
    }
  };

  // 성적서 종류 (mlss vs 성적서(5개 항목)) 변경 핸들러
  const handleDocTypeChange = (newType) => {
    matching.setSelectedPrefix(newType);

    // 이미 생성된 파일명들의 접두어를 일괄 교체
    const oldPrefixes = ['mlss', '성적서(5개 항목)', '성적서'];
    setPages((prev) =>
      prev.map((p) => {
        if (!p.customFileName) return p;
        let updatedName = p.customFileName;
        for (const old of oldPrefixes) {
          if (updatedName.startsWith(`${old}_`)) {
            updatedName = `${newType}_${updatedName.slice(old.length + 1)}`;
            break;
          }
        }
        return { ...p, customFileName: updatedName };
      })
    );

    if (matching.customFileName) {
      let updatedCustomName = matching.customFileName;
      for (const old of oldPrefixes) {
        if (updatedCustomName.startsWith(`${old}_`)) {
          updatedCustomName = `${newType}_${updatedCustomName.slice(old.length + 1)}`;
          break;
        }
      }
      matching.setCustomFileName(updatedCustomName);
    }
  };

  // 파일명 수정 핸들러
  const handleFileNameChange = (newVal) => {
    if (activePageForName) {
      setPages(prev => {
        const next = [...prev];
        if (next[activePageForName.pageIndex]) {
          next[activePageForName.pageIndex] = {
            ...next[activePageForName.pageIndex],
            customFileName: newVal
          };
        }
        return next;
      });
    }
    matching.setCustomFileName(newVal);
  };

  // 최종 매칭 완료 핸들러
  const handleConfirmManualStep = async () => {
    await matching.startUpload(pages, pdfDocument, pdfFile, setPages, globalBoxes);
  };

  // 전체 취소 핸들러
  const handleReset = () => {
    matching.reset();
    resetPdfLoader();
    setPdfFile(null);
  };

  // 업로드 시작 핸들러
  const handleStartUpload = async () => {
    await matching.startUpload(pages, pdfDocument, pdfFile, setPages, globalBoxes);
  };

  return (
    <div style={{ padding: 24, height: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column', gap: 16, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: '#333', margin: 0 }}>성적서 수동 매칭</h1>
          {pdfFile && (
            <button
              onClick={() => {
                if (window.confirm('현재 작업을 취소하고 다른 PDF 파일을 올릴 수 있도록 초기 화면으로 돌아가시겠습니까?')) {
                  handleReset();
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 10px',
                borderRadius: 6,
                border: '1px solid #d1d5db',
                backgroundColor: '#ffffff',
                color: '#4b5563',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                userSelect: 'none',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = '#fee2e2';
                e.currentTarget.style.borderColor = '#fca5a5';
                e.currentTarget.style.color = '#dc2626';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = '#ffffff';
                e.currentTarget.style.borderColor = '#d1d5db';
                e.currentTarget.style.color = '#4b5563';
              }}
              title="현재 마운트된 PDF를 해제하고 초기 화면으로 되돌립니다"
            >
              🔄 초기화
            </button>
          )}
        </div>
        {pdfFile && (
          <span style={{ fontSize: 12, color: '#6b7280', fontWeight: 500 }}>
            현재 파일: <strong style={{ color: '#1f2937' }}>{pdfFile.name}</strong>
          </span>
        )}
      </div>

      {/* 업로드 단계 */}
      {matching.step === 'upload' && (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative', width: '100%', height: '100%' }}>
          <PdfDropZone
            onDrop={handlePdfDrop}
            isDragging={isDragging}
            setIsDragging={setIsDragging}
          />
          
          {/* =========================================================================
              CRITICAL WARNING: PDF 파일 드롭 즉시 로딩 오버레이 노출 조건 (수정 금지)
              - total > 0 만 체크할 경우, 드롭 극초반 버퍼 로드 기간 동안 화면이 반응하지 않아 중복 드롭을 유발합니다.
              - pdfProgress.message가 활성화되는 즉시 화면을 덮어야 하므로 아래 조건을 절대 훼손하지 마십시오.
              ========================================================================= */}
          {/* 진행 상태 오버레이 (드롭존 한가운데 배치) */}
          {(pdfProgress.total > 0 || pdfProgress.message !== '') && (
            <div style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: 'rgba(255, 255, 255, 0.7)',
              backdropFilter: 'blur(8px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 10,
              borderRadius: 16,
              animation: 'fadeInOverlay 0.2s ease-out'
            }}>
              <style dangerouslySetInnerHTML={{ __html: `
                @keyframes fadeInOverlay {
                  from { opacity: 0; }
                  to { opacity: 1; }
                }
              `}} />
              
              <div style={{
                background: '#ffffff',
                border: '1px solid rgba(229, 231, 235, 0.8)',
                boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.08), 0 10px 10px -5px rgba(0, 0, 0, 0.03)',
                borderRadius: 20,
                padding: '24px 32px',
                width: 360,
                display: 'flex',
                flexDirection: 'column',
                gap: 16,
                fontFamily: 'Inter, system-ui, sans-serif',
                animation: 'scaleIn 0.3s cubic-bezier(0.16, 1, 0.3, 1)'
              }}>
                <style dangerouslySetInnerHTML={{ __html: `
                  @keyframes scaleIn {
                    from { transform: scale(0.95); opacity: 0; }
                    to { transform: scale(1); opacity: 1; }
                  }
                `}} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: '#1f2937', display: 'flex', alignItems: 'center', gap: 8 }}>
                    {pdfProgress.percent === 100 ? (
                      <>
                        <span style={{ color: '#10b981', fontSize: 16 }}>✔</span> 분석 완료
                      </>
                    ) : (
                      <>
                        <span style={{
                          display: 'inline-block',
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: '#3b82f6',
                          animation: 'overlayPulse 1.5s infinite'
                        }} />
                        <style dangerouslySetInnerHTML={{ __html: `
                          @keyframes overlayPulse {
                            0% { transform: scale(0.95); opacity: 0.5; }
                            50% { transform: scale(1.1); opacity: 1; }
                            100% { transform: scale(0.95); opacity: 0.5; }
                          }
                        `}} />
                        PDF 분석 중...
                      </>
                    )}
                  </span>
                  <span style={{ fontSize: 14, fontWeight: 800, color: '#3b82f6' }}>
                    {pdfProgress.percent}%
                  </span>
                </div>
                
                <div style={{ fontSize: 13, color: '#4b5563', lineHeight: '1.5', minHeight: 40, display: 'flex', alignItems: 'center', wordBreak: 'keep-all' }}>
                  {pdfProgress.message}
                </div>
                
                {/* 프로그래스 바 */}
                <div style={{
                  width: '100%',
                  height: 8,
                  backgroundColor: '#f3f4f6',
                  borderRadius: 999,
                  overflow: 'hidden'
                }}>
                  <div style={{
                    width: `${pdfProgress.percent}%`,
                    height: '100%',
                    backgroundColor: pdfProgress.percent === 100 ? '#10b981' : '#3b82f6',
                    borderRadius: 999,
                    transition: 'width 0.2s ease-out'
                  }} />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 매칭 단계 */}
      {matching.step === 'matching' && (
        <>
          {/* 옵션: 첫페이지부터 시작 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <input
              type="checkbox"
              id="start-first-page"
              checked={matching.startFromFirstPage}
              onChange={(e) => matching.setStartFromFirstPage(e.target.checked)}
            />
            <label htmlFor="start-first-page" style={{ fontSize: 13, color: '#333' }}>
              첫페이지부터 시작 (기본: 2페이지부터)
            </label>
          </div>

          {/* 3열 레이아웃 */}
          <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '200px 1fr 280px', gap: 16, overflow: 'hidden', minHeight: 0 }}>
            {/* 왼쪽: 페이지 썸네일 */}
            <div style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
              <PageThumbnailPanel
                pages={pages}
                currentPageIndex={matching.currentPageIndex}
                onPageClick={(idx) => {
                  setSelectedMatchedSiteId(null);
                  matching.goToPage(idx);
                }}
                startFromFirstPage={matching.startFromFirstPage}
              />
            </div>

            {/* 중앙: 현장명 영역 인터랙티브 미리보기 + 미지정 현장 리스트뷰 */}
            <div style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* 상단: 현장명 영역 인터랙티브 드래그/확대/영구저장 미리보기 */}
              <CertificateRoiPreview
                src={activePreviewImage}
                region={currentLocationViewport}
                defaultRegion={DEFAULT_LOCATION_VIEWPORT}
                onRegionSave={handleSaveLocationRegion}
                loading={activePreviewPageIndex !== null && !activePreviewImage}
                completed={selectedMatchedSiteId === null && isAllMatched}
                pageNum={activePreviewPage?.pageNum || null}
              />

              {/* 하단: 미지정 현장 리스트뷰 */}
              <div style={{
                flex: 1,
                border: '1px solid #e5e7eb',
                borderRadius: 12,
                backgroundColor: '#ffffff',
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                overflow: 'hidden',
                boxShadow: '0 1px 3px 0 rgba(0,0,0,0.05)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
                  <h3 style={{ fontSize: 14, fontWeight: 700, color: '#1f2937', margin: 0 }}>남은 현장 ({matching.availableSites.size})</h3>
                  <input
                    type="text"
                    placeholder="🔍 현장명 필터 검색..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 8,
                      border: '1px solid #d1d5db',
                      fontSize: 12,
                      width: 180,
                      outline: 'none',
                      transition: 'all 0.15s ease'
                    }}
                    onFocus={(e) => e.target.style.borderColor = '#2563eb'}
                    onBlur={(e) => e.target.style.borderColor = '#d1d5db'}
                  />
                </div>

                <div style={{
                  flex: 1,
                  overflowY: 'auto',
                  border: '1px solid #f3f4f6',
                  borderRadius: 8,
                  padding: 4
                }}>
                  {filteredAvailableList.length === 0 ? (
                    <div style={{ fontSize: 13, color: '#9ca3af', padding: '24px 0', textAlign: 'center' }}>
                      검색 결과가 없거나 남은 현장이 없습니다.
                    </div>
                  ) : (
                    filteredAvailableList.map(s => (
                      <div
                        key={s.id}
                        onClick={() => handleAssignSite(s.id)}
                        style={{
                          padding: '10px 14px',
                          borderRadius: 8,
                          fontSize: 13,
                          color: '#374151',
                          cursor: 'pointer',
                          marginBottom: 4,
                          transition: 'all 0.15s ease',
                          backgroundColor: 'transparent',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between'
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.backgroundColor = '#f3f4f6';
                          e.currentTarget.style.transform = 'translateX(4px)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.backgroundColor = 'transparent';
                          e.currentTarget.style.transform = 'translateX(0)';
                        }}
                      >
                        <span>{s.site_name}</span>
                        <span style={{ fontSize: 11, color: '#3b82f6', opacity: 0.8 }}>지정 →</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* 오른쪽: 지정 완료 현장 리스트뷰 + 되돌리기 버튼 + 메타 정보 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflow: 'hidden' }}>
              {/* 지정 완료 현장 리스트뷰 */}
              <div style={{
                border: '1px solid #e5e7eb',
                borderRadius: 12,
                backgroundColor: '#ffffff',
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                height: 250,
                flexShrink: 0,
                boxShadow: '0 1px 3px 0 rgba(0,0,0,0.05)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3 style={{ fontSize: 13, fontWeight: 700, color: '#374151', margin: 0 }}>
                    지정 완료 현장 ({matchedPageList.length})
                  </h3>
                  
                  {/* 되돌리기 버튼 (왼쪽 화살표) */}
                  <button
                    onClick={handleUndoMatch}
                    disabled={!selectedMatchedSiteId}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: selectedMatchedSiteId ? '1px solid #fda4af' : '1px solid #e5e7eb',
                      backgroundColor: selectedMatchedSiteId ? '#fff1f2' : '#f9fafb',
                      color: selectedMatchedSiteId ? '#dc2626' : '#9ca3af',
                      cursor: selectedMatchedSiteId ? 'pointer' : 'not-allowed',
                      fontSize: 12,
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      transition: 'all 0.15s ease'
                    }}
                    onMouseEnter={(e) => { if (selectedMatchedSiteId) e.currentTarget.style.backgroundColor = '#ffe4e6'; }}
                    onMouseLeave={(e) => { if (selectedMatchedSiteId) e.currentTarget.style.backgroundColor = '#fff1f2'; }}
                  >
                    ← 되돌리기
                  </button>
                </div>

                <div style={{
                  flex: 1,
                  overflowY: 'auto',
                  border: '1px solid #f3f4f6',
                  borderRadius: 8,
                  padding: 4
                }}>
                  {matchedPageList.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#9ca3af', padding: '24px 0', textAlign: 'center' }}>
                      아직 지정된 현장이 없습니다.
                    </div>
                  ) : (
                    matchedPageList.map(item => {
                      const isSelected = item.siteId === selectedMatchedSiteId;
                      return (
                        <div
                          key={item.siteId}
                          onClick={() => setSelectedMatchedSiteId(item.siteId)}
                          style={{
                            padding: '8px 10px',
                            borderRadius: 6,
                            fontSize: 12,
                            cursor: 'pointer',
                            marginBottom: 4,
                            backgroundColor: isSelected ? '#eff6ff' : 'transparent',
                            border: isSelected ? '1px solid #bfdbfe' : '1px solid transparent',
                            color: isSelected ? '#1e3a8a' : '#4b5563',
                            transition: 'all 0.1s ease',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center'
                          }}
                        >
                          <span style={{ fontWeight: isSelected ? 700 : 500 }}>
                            P{item.pageNum} - {item.siteName}
                          </span>
                          {isSelected && <span style={{ fontSize: 10, color: '#3b82f6' }}>선택됨</span>}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <DateSelector
                extractedDates={extractDatesFromFileName(pdfFile?.name || '')}
                selectedDate={matching.selectedDate}
                onSelect={handleDateChange}
              />

              <DocTypeSelector
                selectedType={matching.selectedPrefix}
                onSelect={handleDocTypeChange}
              />

              <FileNameEditor
                fileName={currentFileNameValue}
                onChange={handleFileNameChange}
              />

              <button
                onClick={handleConfirmManualStep}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: '#2563eb',
                  color: 'white',
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flexShrink: 0,
                  boxShadow: '0 4px 6px -1px rgba(37, 99, 235, 0.2)',
                  transition: 'all 0.15s ease'
                }}
                onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#1d4ed8'}
                onMouseLeave={(e) => e.currentTarget.style.backgroundColor = '#2563eb'}
              >
                매칭 최종 완료
              </button>
            </div>
          </div>
        </>
      )}

      {/* 완료 단계 */}
      {matching.step === 'complete' && (
        <div style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#f3f4f6',
          borderRadius: 16,
          padding: 24,
          overflowY: 'auto'
        }}>
          <div style={{ width: '100%', maxWidth: '480px' }}>
            <CompletionSummary
              pages={pages}
              uploadProgress={matching.uploadProgress}
              onStartUpload={handleStartUpload}
              onReset={handleReset}
            />
          </div>
        </div>
      )}

      {/* 업로드 중 */}
      {matching.step === 'uploading' && (
        <div style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#f3f4f6',
          borderRadius: 16,
          padding: 24,
          overflowY: 'auto'
        }}>
          <div style={{ width: '100%', maxWidth: '480px' }}>
            <CompletionSummary
              pages={pages}
              uploadProgress={matching.uploadProgress}
              onStartUpload={handleStartUpload}
              onReset={handleReset}
            />
          </div>
        </div>
      )}
    </div>
  );
}
