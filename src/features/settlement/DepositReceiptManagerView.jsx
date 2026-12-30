import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { FileCheck, ArrowLeft, Building2, ExternalLink, CheckCircle2, Grid, Upload, Download, Loader2, RefreshCw } from 'lucide-react';
import { useSiteMaster } from '../certificate/hooks/useSiteMaster';
import { usePdfLoader } from '../certificate/pdf-parser/hooks/usePdfLoader';
import { VendorManagerModal } from './components/VendorManagerModal';
import { SiteVendorMappingModal } from './components/SiteVendorMappingModal';
import { getVendorList, fetchVendorList } from './utils/vendorStorage';
import { DriveDocDownloadModal } from './components/DriveDocDownloadModal';
import { DepositReceiptZoomPreview } from './components/DepositReceiptZoomPreview';
import {
  DEFAULT_DEPOSIT_PREVIEW_REGIONS,
  loadSavedDepositPreviewRegions,
  saveDepositPreviewRegions,
} from './utils/depositPreviewConfig';
import { apiClient } from '../../core/api/apiClient.js';

export function DepositReceiptManagerView() {
  const { siteMaster = [], loading: sitesLoading, invalidateCache: refreshSiteMaster } = useSiteMaster();
  const { loadPdf, generateThumbnail } = usePdfLoader();

  const [pdfFile, setPdfFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);

  // 저장 중복 클릭 방지 및 실시간 진행률 상태
  const [isSaving, setIsSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState({
    show: false,
    step: 1, // 1: 준비, 2: Google Drive 업로드
    current: 0,
    total: 0,
    percent: 0,
    fileName: '',
    message: '',
  });
  const savingRef = useRef(false);

  // PDF 로드 및 4분할 진행률 상태
  const [splitProgress, setSplitProgress] = useState({
    show: false,
    current: 0,
    total: 0,
    percent: 0,
    message: '',
  });

  // PDF 파일 선택 / 드롭 처리
  const handlePdfSelect = async (e) => {
    const files = e.target.files || e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const file = files[0];
    if (file.name.toLowerCase().endsWith('.pdf')) {
      try {
        const res = await apiClient.get('/api/settlement/check-duplicate-source', {
          fileName: file.name,
          documentType: 'deposit',
          targetYm,
        });
        if (res?.exists) {
          const proceed = window.confirm(`같은 파일('${file.name}')이 이미 등록되어 있습니다.\n재매칭하시겠습니까?`);
          if (!proceed) {
            if (e.target) e.target.value = '';
            return;
          }
        }
      } catch (_) {}

      setPdfFile(file);
      setMatchedItems({});
      setSelectedMatchedId(null);
      setSplitProgress({ show: true, current: 0, total: 1, percent: 5, message: 'PDF 문서 로드 중...' });

      try {
        const pages = await loadPdf(file, { extractText: true });
        if (!pages?.length) {
          setSplitProgress({ show: false, current: 0, total: 0, percent: 0, message: '' });
          return;
        }
        const nextItems = [];
        const pageBanks = pages.map((page) => detectDepositBank(page));
        for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
          const bankType = pageBanks[pageIndex];
          const pageRois = bankType === '국민은행' ? KB_DEPOSIT_RECEIPT_ROIS : IBK_DEPOSIT_RECEIPT_ROIS;
          const percent = Math.round(((pageIndex + 1) / pages.length) * 100);
          setSplitProgress({
            show: true,
            current: pageIndex + 1,
            total: pages.length,
            percent,
            message: `${bankType} 입금표 분할 중... (${pageIndex + 1} / ${pages.length} 페이지)`,
          });

          // 확대 시 글씨가 선명하게 보이도록 고해상도(240 DPI) 렌더링
          const pageImage = await generateThumbnail(pageIndex, pages, 240 / 72);
          if (!pageImage) continue;
          for (const roi of pageRois) {
            const imageDataUrl = await cropDepositReceipt(pageImage, roi);
            if (imageDataUrl) {
              nextItems.push({
                id: `receipt-${pageIndex + 1}-${roi.id}`,
                pageNumber: pageIndex + 1,
                receiptNumber: roi.id,
                bankType,
                label: `${pageIndex + 1}-${roi.id}`,
                imageDataUrl,
              });
            }
          }
          await new Promise(r => setTimeout(r, 0));
        }
        setSplitItems(nextItems);
        setSelectedIndex(0);
      } finally {
        setSplitProgress({ show: false, current: 0, total: 0, percent: 0, message: '' });
      }
    } else {
      alert('PDF 파일만 선택이 가능합니다.');
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    handlePdfSelect(e);
  };

  // 1페이지 4분할 입금표 데이터 (PDF 파일 미업로드 시 빈 배열)
  const [splitItems, setSplitItems] = useState([]);

  const [selectedIndex, setSelectedIndex] = useState(0);

  // 은행별 확대/이동 위치 영구 저장 상태 (다음 입금표 이동 및 재실행 시 유지)
  const [previewRegions, setPreviewRegions] = useState(() => loadSavedDepositPreviewRegions());

  const handleSavePreviewRegion = useCallback((bankKey, nextRegion) => {
    setPreviewRegions((prev) => {
      const next = {
        ...prev,
        [bankKey]: nextRegion,
      };
      saveDepositPreviewRegions(next);
      return next;
    });
  }, []);

  // 거래처 관리 모달 상태
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [siteVendorMappingOpen, setSiteVendorMappingOpen] = useState(false);
  const [vendorList, setVendorList] = useState(() => getVendorList());
  const [selectedVendorId, setSelectedVendorId] = useState(() => {
    const list = getVendorList();
    return list[0]?.id || '';
  });
  const [siteVendorMappings, setSiteVendorMappings] = useState([]);
  const [vendorPicker, setVendorPicker] = useState(null);

  // 거래처 목록 및 현장별 거래처 매핑 실시간 새로고침 (캐시 우회 force=true)
  const reloadSiteVendorMappings = useCallback(async (currentPicker = null) => {
    try {
      const [vList, mapRes] = await Promise.all([
        fetchVendorList(true).catch(() => getVendorList()),
        apiClient.get('/api/settlement/site-vendor-mappings', { _t: Date.now() }).catch(() => ({ mappings: [] })),
      ]);
      const validVendors = Array.isArray(vList) ? vList : [];
      setVendorList(validVendors);
      let updatedMappings = [];
      if (mapRes && mapRes.success && Array.isArray(mapRes.mappings)) {
        updatedMappings = mapRes.mappings;
        setSiteVendorMappings(mapRes.mappings);
      } else if (mapRes && Array.isArray(mapRes.mappings)) {
        updatedMappings = mapRes.mappings;
        setSiteVendorMappings(mapRes.mappings);
      }

      if (currentPicker?.site) {
        const s = currentPicker.site;
        const sId = String(s.site_id || s.id);
        const mapping = updatedMappings.find((item) => item.site_id === sId) || updatedMappings.find((item) => item.site_name === s.site_name);
        const mappedIds = [
          mapping?.sludge_vendor_id_1,
          mapping?.sludge_vendor_id_2,
          mapping?.medicine_vendor_id,
          mapping?.water_vendor_id,
          mapping?.kit_vendor_id,
        ].filter(Boolean);
        const findVendor = (value) => {
          const token = String(value || '').replace(/\s+/g, '');
          if (!token) return null;
          const found = validVendors.find((vendor) => {
            const names = [vendor.id, vendor.company_name, vendor.short_name].map((name) => String(name || '').replace(/\s+/g, ''));
            return names.some((name) => name === token || name.includes(token) || token.includes(name));
          });
          if (found) return found;
          return {
            id: String(value).trim(),
            company_name: String(value).trim(),
            short_name: String(value).trim(),
            category: '기타',
          };
        };
        const vendors = [...new Map(mappedIds.map((value) => [value, findVendor(value)]).filter(([, vendor]) => vendor)).values()];
        setVendorPicker(prev => prev ? { ...prev, vendors: vendors.length > 0 ? vendors : validVendors } : null);
      }
    } catch (err) {
      console.warn('[DepositReceiptManagerView] 거래처/매핑 동기화 오류:', err);
    }
  }, []);

  // 마운트 시 최신 시트 거래처 및 매핑 즉시 로드
  useEffect(() => {
    reloadSiteVendorMappings();
  }, [reloadSiteVendorMappings]);
  const [targetYm, setTargetYm] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [manualVendorName, setManualVendorName] = useState('');
  const [isDriveDownloading, setIsDriveDownloading] = useState(false);

  // 현장 필터 및 매칭 상태
  const [siteSearch, setSiteSearch] = useState('');
  const [matchedItems, setMatchedItems] = useState({}); // { itemId: { siteId, siteName, vendorName, filename } }
  const [selectedMatchedId, setSelectedMatchedId] = useState(null);
  const [matchedPreview, setMatchedPreview] = useState(null);

  // 정산 관리 전용 현장 제외 키워드 ('오수처리장', '양북임시', '시화호', '낙동강' 2개 등)
  const isExcludedSite = (siteName = '') => {
    return ['오수처리장', '양북임시', '시화호', '낙동강'].some(keyword => siteName.includes(keyword));
  };

  // 가나다 정렬 현장 목록 (제외 대상 현장 제외)
  const sortedSites = useMemo(() => {
    const rawList = Array.isArray(siteMaster) ? siteMaster : [];
    const filtered = rawList.filter(s => !isExcludedSite(s.site_name));
    return [...filtered].sort((a, b) => (a.site_name || '').localeCompare(b.site_name || '', 'ko'));
  }, [siteMaster]);

  // 미지정 현장 목록
  const availableSites = useMemo(() => {
    return sortedSites.filter(s => {
      const sId = s.site_id || s.id;
      const mapping = siteVendorMappings.find((item) => item.site_id === String(sId)) || siteVendorMappings.find((item) => item.site_name === s.site_name);
      const mappedValues = [mapping?.sludge_vendor_id_1, mapping?.sludge_vendor_id_2, mapping?.medicine_vendor_id, mapping?.water_vendor_id, mapping?.kit_vendor_id].filter(Boolean);
      const requiredVendorIds = mappedValues.map((value) => {
        const token = String(value || '').replace(/\s+/g, '');
        if (!token) return null;
        const found = vendorList.find((vendor) => [vendor.id, vendor.company_name, vendor.short_name].some((name) => {
          const candidate = String(name || '').replace(/\s+/g, '');
          return candidate === token || candidate.includes(token) || token.includes(candidate);
        }));
        return found?.id || String(value).trim();
      }).filter(Boolean);
      const completed = requiredVendorIds.length > 0
        ? requiredVendorIds.every((vendorId) => Object.values(matchedItems).some((item) => item.siteId === sId && item.vendorId === vendorId))
        : Object.values(matchedItems).some((item) => item.siteId === sId);
      return !completed && (s.site_name || '').toLowerCase().includes(siteSearch.toLowerCase());
    });
  }, [sortedSites, siteSearch, siteVendorMappings, vendorList, matchedItems]);

  const activeItem = splitItems[selectedIndex] || null;
  const activeMatched = activeItem ? matchedItems[activeItem.id] : null;
  const selectedMatchedItem = selectedMatchedId ? matchedItems[selectedMatchedId] : null;

  // 거래처 목록 동기화
  const handleVendorChange = (nextList) => {
    setVendorList(nextList);
    if (!selectedVendorId && nextList.length > 0) {
      setSelectedVendorId(nextList[0].id);
    }
  };

  // 원클릭 현장 지정 매칭
  const handleSelectSite = (site, vendorOverride) => {
    if (!activeItem) return;

    const activeVendor = vendorOverride || vendorList.find(v => v.id === selectedVendorId) || vendorList[0];
    const vendorShort = activeVendor?.short_name || activeVendor?.company_name || '거래처';

    const filename = `입금표_${targetYm}_${site.site_name} ${vendorShort}.jpg`;

    const targetSiteId = site.site_id || site.id;
    setMatchedItems(prev => ({
      ...prev,
      [activeItem.id]: {
        itemId: activeItem.id,
        siteId: targetSiteId,
        siteName: site.site_name,
        vendorId: activeVendor?.id || '',
        vendorName: vendorShort,
        filename,
      }
    }));

    setVendorPicker(null);

    // 다음 미지정 입금표 카드로 포커스 자동 이동
    const nextUnmatchedIndex = splitItems.findIndex((item, idx) => idx > selectedIndex && !matchedItems[item.id]);
    if (nextUnmatchedIndex !== -1) {
      setSelectedIndex(nextUnmatchedIndex);
    }
  };

  const openSiteVendorPicker = (event, site) => {
    if (!activeItem) return;
    const siteId = String(site.site_id || site.id);
    const mapping = siteVendorMappings.find((item) => item.site_id === siteId) || siteVendorMappings.find((item) => item.site_name === site.site_name);
    const mappedIds = [mapping?.sludge_vendor_id_1, mapping?.sludge_vendor_id_2, mapping?.medicine_vendor_id, mapping?.water_vendor_id, mapping?.kit_vendor_id].filter(Boolean);
    const findVendor = (value) => {
      const token = String(value || '').replace(/\s+/g, '');
      if (!token) return null;
      const found = vendorList.find((vendor) => {
        const names = [vendor.id, vendor.company_name, vendor.short_name].map((name) => String(name || '').replace(/\s+/g, ''));
        return names.some((name) => name === token || name.includes(token) || token.includes(name));
      });
      if (found) return found;
      return {
        id: String(value).trim(),
        company_name: String(value).trim(),
        short_name: String(value).trim(),
        category: '기타',
      };
    };
    const vendors = [...new Map(mappedIds.map((value) => [value, findVendor(value)]).filter(([, vendor]) => vendor)).values()];

    // 매핑된 거래처가 2개 이상이면 팝업 선택창 노출
    if (vendors.length >= 2) {
      setVendorPicker({ site, vendors, x: Math.min(event.clientX + 18, window.innerWidth - 280), y: Math.min(event.clientY - 18, window.innerHeight - 240) });
      return;
    }

    // 매핑된 거래처가 1개이면 해당 거래처로 즉시 매칭
    if (vendors.length === 1) {
      handleSelectSite(site, vendors[0]);
      return;
    }

    // 매핑 정보가 시트에 없거나 등록되지 않은 경우: 우측 패널에서 선택된 기본 거래처(selectedVendorId)로 즉시 원클릭 지정
    const activeVendor = vendorList.find(v => v.id === selectedVendorId) || vendorList[0];
    handleSelectSite(site, activeVendor);
  };

  // 되돌리기
  const handleUndoMatch = () => {
    if (!selectedMatchedId) return;
    const item = matchedItems[selectedMatchedId];
    if (!item) return;

    setMatchedItems(prev => {
      const next = { ...prev };
      delete next[selectedMatchedId];
      return next;
    });

    // 되돌리기 된 해당 분할 항목으로 포커스 자동 이동
    const targetIndex = splitItems.findIndex(s => s.id === item.itemId || s.id === selectedMatchedId);
    if (targetIndex !== -1) {
      setSelectedIndex(targetIndex);
    }

    setSelectedMatchedId(null);
  };

  // 목록에 없는 비고정/공사 거래처 직접 수동 매칭 (매칭 목록 등록과 동시에 바탕화면 즉시 저장!)
  const handleManualMatch = async () => {
    if (!activeItem) {
      alert('먼저 매칭할 입금표 항목을 선택해주세요.');
      return;
    }
    const trimmed = manualVendorName.trim();
    if (!trimmed) {
      alert('지정할 거래처명(또는 공사/항목명)을 입력해주세요.');
      return;
    }

    const baseFilename = `입금표_${targetYm}_${trimmed}.jpg`;
    const existing = new Set(Object.values(matchedItems)
      .filter(item => item.itemId !== activeItem.id)
      .map(item => item.filename));
    let filename = baseFilename;
    if (existing.has(baseFilename)) {
      let num = 2;
      while (existing.has(`입금표_${targetYm}_${trimmed} (${num}).jpg`)) num += 1;
      filename = `입금표_${targetYm}_${trimmed} (${num}).jpg`;
    }

    const manualItem = {
      itemId: activeItem.id,
      siteId: 'manual',
      siteName: trimmed,
      vendorName: trimmed,
      filename,
      isManual: true,
    };

    setMatchedItems(prev => ({
      ...prev,
      [activeItem.id]: manualItem,
    }));

    setManualVendorName('');

    // 다음 미매칭 항목으로 자동 이동
    const nextUnmatchedIndex = splitItems.findIndex((s, idx) => idx > selectedIndex && !matchedItems[s.id]);
    if (nextUnmatchedIndex !== -1) {
      setSelectedIndex(nextUnmatchedIndex);
    }

    // 바탕화면 입금표 폴더에 즉시 저장
    await handleSaveWork(manualItem);
  };

  // 목록에 없는 비고정/공사 거래처 직접 수동 매칭 후 즉시 저장 (동일 동작)
  const handleManualMatchAndSave = handleManualMatch;

  // 실시간 예상 파일명
  const getLiveFilename = (siteName = '현장명') => {
    if (manualVendorName.trim()) {
      return `입금표_${targetYm}_${manualVendorName.trim()}.jpg`;
    }
    const activeVendor = vendorList.find(v => v.id === selectedVendorId) || vendorList[0];
    const vendorShort = activeVendor?.short_name || activeVendor?.company_name || '업체명(단축명)';
    return `입금표_${targetYm}_${siteName} ${vendorShort}.jpg`;
  };

  const handleSaveWork = async (singleItem = null) => {
    // 중복 클릭 및 동시 실행 방지 락
    if (savingRef.current || isSaving) return;

    // React 이벤트 객체 방어: singleItem이 실제 매칭 항목 객체(filename과 itemId 필요)인지 검사
    const isValidSingleItem = singleItem && typeof singleItem === 'object' && !singleItem.nativeEvent && singleItem.itemId && singleItem.filename;
    let itemsToProcess = [];
    if (isValidSingleItem) {
      itemsToProcess = [singleItem];
    } else {
      let effectiveMatched = { ...matchedItems };
      if (activeItem && manualVendorName.trim()) {
        const trimmed = manualVendorName.trim();
        const baseFilename = `입금표_${targetYm}_${trimmed}.jpg`;
        const manualItem = {
          itemId: activeItem.id,
          siteId: 'manual',
          siteName: trimmed,
          vendorName: trimmed,
          filename: baseFilename,
          isManual: true,
        };
        effectiveMatched[activeItem.id] = manualItem;
        setMatchedItems(effectiveMatched);
        setManualVendorName('');
      }
      itemsToProcess = Object.values(effectiveMatched);
    }

    const entries = itemsToProcess.map((item) => ({
      filename: item.filename,
      imageDataUrl: splitItems.find((split) => split.id === item.itemId)?.imageDataUrl,
    }));
    if (!entries.length) return alert('저장할 입금표 매칭이 없습니다.\n\n먼저 입금표를 선택하고 거래처명을 지정하거나 매칭을 진행해주세요.');
    if (entries.some((entry) => !entry.imageDataUrl)) return alert('입금표 이미지를 준비하지 못했습니다.');

    savingRef.current = true;
    setIsSaving(true);
    setSaveProgress({
      show: true,
      step: 2,
      current: 0,
      total: entries.length,
      percent: 0,
      fileName: entries[0]?.filename || '',
      message: `Google Drive (월정산/${targetYm}) 업로드 중... (0 / ${entries.length})`,
    });

    try {
      let savedCount = 0;
      let targetDir = '';
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const percent = Math.round(((i + 1) / entries.length) * 100);
        setSaveProgress({
          show: true,
          step: 2,
          current: i + 1,
          total: entries.length,
          percent,
          fileName: entry.filename,
          message: `Google Drive (월정산/${targetYm}) 업로드 중... (${i + 1} / ${entries.length}) [${percent}%]`,
        });

        const result = await apiClient.post('/api/settlement/save-matched-images', {
          targetYm,
          documentType: 'deposit',
          entries: [entry],
          sourcePdfName: pdfFile?.name || '',
        }, { timeout: 300000 });
        savedCount += result.savedFiles?.length || 0;
        targetDir = result.targetDir || targetDir;
      }

      setSaveProgress({
        show: true,
        step: 2,
        current: entries.length,
        total: entries.length,
        percent: 100,
        fileName: '저장 완료',
        message: 'Google Drive 저장 완료!',
      });

      alert(`${savedCount}개 입금표 파일을 Google Drive(월정산/${targetYm})에 성공적으로 업로드했습니다!\n저장 경로: ${targetDir}`);
      if (!singleItem) {
        setMatchedItems({});
        setSelectedMatchedId(null);
        setVendorPicker(null);
      }
    } catch (error) {
      alert(`입금표 저장에 실패했습니다.\n${error.message}`);
    } finally {
      savingRef.current = false;
      setIsSaving(false);
      setSaveProgress({
        show: false,
        step: 1,
        current: 0,
        total: 0,
        percent: 0,
        fileName: '',
        message: '',
      });
    }
  };

  const handleDriveDownload = async () => {
    setIsDriveDownloading(true);
    try {
      const response = await apiClient.getRaw('/api/settlement/drive-folder-download', { targetYm, documentType: 'deposit' });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Drive 입금표 폴더를 찾지 못했습니다.');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = `입금표_${targetYm}.zip`; document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
    } catch (error) { alert(error.message); } finally { setIsDriveDownloading(false); }
  };

  const handleSyncSheets = useCallback(async () => {
    setIsSyncing(true);
    try {
      refreshSiteMaster?.();
      await reloadSiteVendorMappings(vendorPicker);
      alert('구글 시트의 최신 현장 및 거래처 매핑 정보를 성공적으로 동기화했습니다.');
    } catch (err) {
      alert(`시트 동기화 실패: ${err.message}`);
    } finally {
      setIsSyncing(false);
    }
  }, [refreshSiteMaster, reloadSiteVendorMappings, vendorPicker]);

  return (
    <div style={containerStyle}>
      {/* ── 헤더 바 ── */}
      <div style={headerBarStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <FileCheck size={22} color="#16a34a" />
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: '#0f172a' }}>
              입금표 관리 (1페이지 4분할 크롭)
            </h2>
            <span style={{ fontSize: '12px', color: '#64748b' }}>
              A4 1페이지 4개 입금표 ROI 자동 분할 & 성적서 방식 3열 고속 매칭
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <button
            onClick={handleSyncSheets}
            disabled={isSyncing}
            style={{ ...btnWebappStyle, background: '#f0fdf4', color: '#16a34a', borderColor: '#bbf7d0' }}
            title="구글 시트의 최신 거래처 및 현장 매핑 정보 다시 불러오기"
          >
            {isSyncing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} 시트 새로고침
          </button>
          <button onClick={() => setDownloadModalOpen(true)} style={btnWebappStyle}>
            <Download size={14} /> Drive 입금표 다운로드
          </button>
          <button
            onClick={() => setSiteVendorMappingOpen(true)}
            style={btnWebappStyle}
          >
            <Building2 size={14} /> 현장별 거래처 매칭
          </button>
          <button onClick={() => setVendorModalOpen(true)} style={btnVendorStyle}>
            <Building2 size={14} /> 거래처 관리
          </button>
        </div>
      </div>

      {/* ── 3열 고속 매칭 메인 레이아웃 (성적서 수동 매칭 규칙 100% 반영) ── */}
      <div style={grid3ColStyle}>

        {/* ── 1열: 1페이지 4개 분할 입금표 썸네일 목록 (PDF 드롭존 포함) ── */}
        <div
          style={{
            ...col1Style,
            border: isDragging ? '2px dashed #16a34a' : '1.5px solid #e2e8f0',
            background: isDragging ? '#f0fdf4' : '#ffffff'
          }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div style={panelHeaderStyle}>
            <Grid size={14} style={{ marginRight: '6px' }} />
            <span>분할 입금표 목록 ({splitItems.length}개)</span>
          </div>

          {/* PDF 드롭안내 또는 리스트 */}
          <div style={{ padding: '10px 10px 4px 10px' }}>
            <label style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '12px',
              border: '1.5px dashed #cbd5e1',
              borderRadius: '8px',
              background: '#f8fafc',
              cursor: 'pointer',
              textAlign: 'center'
            }}>
              <Upload size={18} color="#16a34a" style={{ marginBottom: '4px' }} />
              <span style={{ fontSize: '12px', fontWeight: 800, color: '#14532d' }}>
                {pdfFile ? '다른 입금표 PDF 파일로 교체' : '여기에 입금표 PDF 드롭 또는 클릭'}
              </span>
              <span style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
              은행 자동 판별 · 기업은행 4줄 / 국민은행 2×2 분할
              </span>
              <input type="file" accept=".pdf" onChange={handlePdfSelect} style={{ display: 'none' }} />
            </label>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {splitItems.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const isMatched = Boolean(matchedItems[item.id]);
              return (
                <div
                  key={item.id}
                  onClick={() => setSelectedIndex(idx)}
                  style={{
                    padding: '10px',
                    borderRadius: '8px',
                    border: isSelected ? '2px solid #16a34a' : '1px solid #e2e8f0',
                    background: isSelected ? '#f0fdf4' : isMatched ? '#eff6ff' : '#ffffff',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontWeight: 800, fontSize: '12px', color: isSelected ? '#15803d' : '#334155' }}>
                      {item.label}
                    </span>
                    <span style={{ fontSize: '10px', color: item.bankType === '국민은행' ? '#7c3aed' : '#2563eb', fontWeight: 700 }}>
                      {item.bankType}
                    </span>
                  </div>
                  {isMatched && (
                    <span style={{ fontSize: '11px', fontWeight: 800, color: '#16a34a', background: '#dcfce7', padding: '2px 6px', borderRadius: '4px' }}>
                      매칭완료
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ── 2열: (상단) 인터랙티브 확대·드래그 미리보기 + (하단) 남은 현장 리스트 ── */}
        <div style={col2Style}>
          {/* 상단: 확대/드래그 및 은행별 위치 자동 기억 미리보기 */}
          <DepositReceiptZoomPreview
            src={activeItem?.imageDataUrl || null}
            label={activeItem?.label || '입금표'}
            bankType={activeItem?.bankType || '기업은행'}
            region={previewRegions[activeItem?.bankType || '기업은행']}
            defaultRegion={DEFAULT_DEPOSIT_PREVIEW_REGIONS[activeItem?.bankType || '기업은행']}
            onRegionSave={handleSavePreviewRegion}
            emptyText={activeMatched ? `[매칭 완료: ${activeMatched.siteName} (${activeMatched.vendorName})]` : '입금표 PDF를 선택하세요'}
          />

          {/* 하단: 남은 현장 리스트 (가나다 사전순 정렬) */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '8px 12px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <input
                type="text"
                placeholder="현장명 검색..."
                value={siteSearch}
                onChange={(e) => setSiteSearch(e.target.value)}
                style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px' }}>
              {sitesLoading ? (
                <div style={{ color: '#94a3b8', fontSize: '12px', textAlign: 'center', padding: '20px' }}>현장 목록 로딩 중...</div>
              ) : availableSites.length === 0 ? (
                <div style={{ color: '#94a3b8', fontSize: '12px', textAlign: 'center', padding: '20px' }}>모든 현장의 지정을 완료하였거나 검색 결과가 없습니다.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {availableSites.map(site => (
                    <div
                      key={site.site_id || site.id || site.site_name}
                      onClick={(event) => openSiteVendorPicker(event, site)}
                      style={siteItemStyle}
                    >
                      <span style={{ fontWeight: 700, fontSize: '13px', color: '#1e293b' }}>{site.site_name}</span>
                      <span style={{ fontSize: '11px', color: '#16a34a', fontWeight: 700 }}>원클릭 지정 ➔</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── 3열: (상단) 지정 완료 현장 리스트 (250px 고정) + (하단) 설정 폼 및 파일명 ── */}
        <div style={col3Style}>
          {/* 상단: 지정 완료 현장 리스트 (250px 고정) */}
          <div style={{ height: '250px', display: 'flex', flexDirection: 'column', borderBottom: '1.5px solid #e2e8f0' }}>
            <div style={{ ...panelHeaderStyle, justifyContent: 'space-between' }}>
              <span>지정 완료 입금표 ({Object.keys(matchedItems).length})</span>
              <button
                onClick={handleUndoMatch}
                disabled={!selectedMatchedId}
                style={{
                  padding: '3px 8px', borderRadius: '4px', border: '1px solid #cbd5e1',
                  background: selectedMatchedId ? '#ffffff' : '#f1f5f9',
                  color: selectedMatchedId ? '#dc2626' : '#94a3b8',
                  fontSize: '11px', fontWeight: 700, cursor: selectedMatchedId ? 'pointer' : 'not-allowed',
                  display: 'flex', alignItems: 'center', gap: '4px'
                }}
              >
                <ArrowLeft size={12} /> 되돌리기
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {Object.values(matchedItems).map(item => {
                const isSelected = selectedMatchedId === item.itemId;
                return (
                  <div
                    key={item.itemId}
                    onClick={() => setSelectedMatchedId(item.itemId)}
                    onDoubleClick={() => {
                      const split = splitItems.find((candidate) => candidate.id === item.itemId);
                      if (split?.imageDataUrl) setMatchedPreview({ item, imageDataUrl: split.imageDataUrl });
                    }}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '6px',
                      border: isSelected ? '2px solid #dc2626' : '1px solid #e2e8f0',
                      background: isSelected ? '#fef2f2' : '#f8fafc',
                      cursor: 'pointer',
                      fontSize: '12px'
                    }}
                  >
                    <div style={{ fontWeight: 800, color: '#0f172a' }}>{item.siteName}</div>
                    <div style={{ color: '#16a34a', fontSize: '11px', wordBreak: 'break-all' }}>{item.filename}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 하단: 입금표 업체 지정 및 실시간 파일명 미리보기 폼 */}
          <div style={{ flex: 1, padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px', overflowY: 'auto' }}>
            {/* 입금표 업체/단축명 선택 */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label style={formLabelStyle}>입금 업체 (단축명)</label>
                <button
                  onClick={() => setVendorModalOpen(true)}
                  style={{ border: 'none', background: 'transparent', color: '#2563eb', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                >
                  + 업체 추가/관리
                </button>
              </div>
              <select
                value={selectedVendorId}
                onChange={(e) => setSelectedVendorId(e.target.value)}
                style={selectStyle}
              >
                {vendorList.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.company_name} ({v.short_name}) - [{v.category}]
                  </option>
                ))}
              </select>
            </div>

            {/* 대상 연월 */}
            <div>
              <label style={formLabelStyle}>대상 연월 (YYYYMM)</label>
              <input
                type="text"
                value={targetYm}
                onChange={(e) => setTargetYm(e.target.value)}
                style={selectStyle}
              />
            </div>

            {/* 목록에 없는 거래처/공사비 직접 수동 매칭 섹션 */}
            <div style={{
              background: '#f8fafc',
              border: '1.5px dashed #94a3b8',
              borderRadius: '8px',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '11px', fontWeight: 800, color: '#334155' }}>
                  ✍️ 목록 외 거래처 직접 지정
                </span>
                <span style={{ fontSize: '10px', color: '#64748b' }}>공사/기타 입금</span>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  placeholder="거래처명 입력 (예: OO건설)"
                  value={manualVendorName}
                  onChange={(e) => setManualVendorName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleManualMatch();
                    }
                  }}
                  style={{
                    flex: 1,
                    padding: '7px 10px',
                    borderRadius: '6px',
                    border: '1px solid #cbd5e1',
                    fontSize: '12px',
                    outline: 'none',
                    background: '#ffffff',
                    minWidth: 0
                  }}
                />
                <button
                  onClick={handleManualMatch}
                  disabled={!activeItem || !manualVendorName.trim()}
                  title={!activeItem ? '매칭할 입금표 항목을 먼저 선택하세요' : '입력한 거래처명으로 현재 항목을 매칭합니다'}
                  style={{
                    padding: '7px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    background: (!activeItem || !manualVendorName.trim()) ? '#cbd5e1' : '#16a34a',
                    color: '#ffffff',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: (!activeItem || !manualVendorName.trim()) ? 'not-allowed' : 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease'
                  }}
                >
                  수동 매칭
                </button>
                <button
                  onClick={handleManualMatchAndSave}
                  disabled={!activeItem || !manualVendorName.trim()}
                  title={!activeItem ? '매칭할 입금표 항목을 먼저 선택하세요' : '현재 입금표를 이 거래처명으로 즉시 바탕화면 폴더에 저장합니다'}
                  style={{
                    padding: '7px 10px',
                    borderRadius: '6px',
                    border: 'none',
                    background: (!activeItem || !manualVendorName.trim()) ? '#cbd5e1' : '#059669',
                    color: '#ffffff',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: (!activeItem || !manualVendorName.trim()) ? 'not-allowed' : 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease',
                    boxShadow: '0 1px 2px rgba(5,150,105,0.2)'
                  }}
                >
                  ⚡ 즉시 저장
                </button>
              </div>
            </div>

            {/* 실시간 파일명 미리보기 */}
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '10px', marginTop: 'auto' }}>
              <div style={{ fontSize: '11px', color: '#15803d', fontWeight: 700 }}>📄 저장될 파일명 예시</div>
              <div style={{ fontSize: '12px', color: '#16a34a', fontWeight: 800, marginTop: '2px', wordBreak: 'break-all' }}>
                {selectedMatchedItem?.filename || getLiveFilename()}
              </div>
              <div style={{ fontSize: '10px', color: '#64748b', marginTop: '4px' }}>
                저장 위치: Google Drive / 월정산 / {targetYm}/
              </div>
            </div>

            {/* 최종 저장 버튼 */}
            <button
              onClick={() => handleSaveWork()}
              disabled={isSaving}
              style={{
                ...btnSaveMainStyle,
                opacity: isSaving ? 0.7 : 1,
                cursor: isSaving ? 'not-allowed' : 'pointer',
              }}
            >
              {isSaving ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> 저장 진행 중 ({saveProgress.current}/{saveProgress.total || 1})...
                </>
              ) : (
                <>
                  <CheckCircle2 size={16} /> Google Drive로 저장
                </>
              )}
            </button>
          </div>
        </div>

      </div>

      {/* 거래처 관리 모달 */}
      {vendorPicker && (
        <div style={{ position: 'fixed', left: vendorPicker.x, top: vendorPicker.y, zIndex: 1500, width: 260, padding: 10, border: '1px solid #86efac', borderRadius: 10, background: '#fff', boxShadow: '0 12px 28px rgba(15,23,42,.22)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#166534' }}>{vendorPicker.site.site_name} 거래처 선택</span>
            <button
              type="button"
              onClick={() => reloadSiteVendorMappings(vendorPicker)}
              title="구글 시트 최신 거래처 새로고침"
              style={{
                padding: '2px 6px',
                borderRadius: '4px',
                border: '1px solid #bbf7d0',
                background: '#f0fdf4',
                fontSize: '10px',
                fontWeight: 700,
                cursor: 'pointer',
                color: '#166534',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '2px',
              }}
            >
              🔄 새로고침
            </button>
          </div>
          {vendorPicker.vendors.map((vendor) => {
            const isAssigned = Object.values(matchedItems).some((item) => item.siteId === (vendorPicker.site.site_id || vendorPicker.site.id) && item.vendorId === vendor.id);
            return <button key={vendor.id} onClick={() => !isAssigned && handleSelectSite(vendorPicker.site, vendor)} style={{ display: 'block', width: '100%', padding: '8px 9px', marginBottom: 4, border: '1px solid #e2e8f0', borderRadius: 6, background: isAssigned ? '#dcfce7' : '#f8fafc', color: '#0f172a', textAlign: 'left', cursor: isAssigned ? 'default' : 'pointer', fontWeight: 700, fontSize: 12 }}>
              {isAssigned ? '✓ ' : ''}{vendor.company_name} {vendor.short_name ? `(${vendor.short_name})` : ''}
            </button>
          })}
          <button onClick={() => setVendorPicker(null)} style={{ width: '100%', border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', fontSize: 11 }}>닫기</button>
        </div>
      )}
      {matchedPreview && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1800, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(15,23,42,.42)' }} onMouseDown={() => setMatchedPreview(null)}>
          <div style={{ width: 'min(760px, 88vw)', maxHeight: '86vh', padding: 14, borderRadius: 12, background: '#fff', boxShadow: '0 20px 56px rgba(15,23,42,.32)' }} onMouseDown={(event) => event.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 9, fontSize: 14, fontWeight: 800, color: '#0f172a' }}><span>{matchedPreview.item.siteName} · {matchedPreview.item.vendorName}</span><button onClick={() => setMatchedPreview(null)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 18 }}>×</button></div>
            <img src={matchedPreview.imageDataUrl} alt={matchedPreview.item.filename} style={{ display: 'block', width: '100%', maxHeight: '72vh', objectFit: 'contain', border: '1px solid #e2e8f0', borderRadius: 8 }} />
          </div>
        </div>
      )}
      <VendorManagerModal
        isOpen={vendorModalOpen}
        onClose={() => {
          setVendorModalOpen(false);
          reloadSiteVendorMappings(vendorPicker);
        }}
        onVendorChange={handleVendorChange}
      />
      <SiteVendorMappingModal
        isOpen={siteVendorMappingOpen}
        onClose={() => {
          setSiteVendorMappingOpen(false);
          reloadSiteVendorMappings(vendorPicker);
        }}
        sites={sortedSites}
        vendors={vendorList}
        onSaved={async () => {
          await reloadSiteVendorMappings(vendorPicker);
        }}
      />
      <DriveDocDownloadModal
        isOpen={downloadModalOpen}
        onClose={() => setDownloadModalOpen(false)}
        initialDocType="deposit"
        initialTargetYm={targetYm}
        sites={sortedSites}
      />

      {/* 실시간 업로드 프로그레스 모달 (중복 클릭 방지 락 연동) */}
      {saveProgress.show && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          backdropFilter: 'blur(3px)',
        }}>
          <div style={{
            width: '480px',
            backgroundColor: '#ffffff',
            borderRadius: '16px',
            padding: '28px 24px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            border: '1px solid #e2e8f0',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                backgroundColor: '#f0fdf4',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#16a34a',
                flexShrink: 0,
              }}>
                <Loader2 size={26} className="animate-spin" />
              </div>
              <div style={{ overflow: 'hidden' }}>
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#0f172a' }}>
                  Google Drive 업로드 중
                </h3>
                <p style={{ margin: '3px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                  Google Drive (월정산/{targetYm}) 업로드 중 ({saveProgress.current} / ${saveProgress.total})
                </p>
              </div>
            </div>

            {/* 프로그레스 바 트랙 */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '13px', fontWeight: 600 }}>
                <span style={{ color: '#334155' }}>
                  Google Drive 동기화
                </span>
                <span style={{ color: '#16a34a', fontWeight: 700 }}>
                  {saveProgress.percent}%
                </span>
              </div>
              <div style={{
                width: '100%',
                height: '10px',
                backgroundColor: '#f1f5f9',
                borderRadius: '999px',
                overflow: 'hidden',
              }}>
                <div style={{
                  width: `${saveProgress.percent}%`,
                  height: '100%',
                  backgroundColor: '#16a34a',
                  borderRadius: '999px',
                  transition: 'width 0.25s ease-out',
                }} />
              </div>
            </div>

            {/* 현재 처리 중인 파일명 */}
            <div style={{
              padding: '10px 12px',
              backgroundColor: '#f8fafc',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
              fontSize: '12px',
              color: '#475569',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
              <span style={{ fontWeight: 700, color: '#1e293b' }}>현재 파일: </span>
              <span title={saveProgress.fileName}>{saveProgress.fileName || '준비 중...'}</span>
            </div>

            <p style={{ margin: 0, fontSize: '11px', color: '#94a3b8', textAlign: 'center' }}>
              저장 완료 시까지 화면을 닫거나 새로고침하지 마세요. (중복 방지 락 활성화됨)
            </p>
          </div>
        </div>
      )}

      {/* PDF 로드 및 4분할 진행 모달 */}
      {splitProgress.show && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          backdropFilter: 'blur(3px)',
        }}>
          <div style={{
            width: '440px',
            backgroundColor: '#ffffff',
            borderRadius: '16px',
            padding: '24px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            border: '1px solid #e2e8f0',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                backgroundColor: '#f0fdf4',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#16a34a',
                flexShrink: 0,
              }}>
                <Loader2 size={24} className="animate-spin" />
              </div>
              <div style={{ overflow: 'hidden' }}>
                <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: '#0f172a' }}>
                  입금표 분할 처리 중
                </h3>
                <p style={{ margin: '3px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                  {splitProgress.message || `PDF 페이지 4분할 이미지 생성 중... (${splitProgress.current} / ${splitProgress.total} 페이지)`}
                </p>
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '12px', fontWeight: 600 }}>
                <span style={{ color: '#334155' }}>페이지 분할 렌더링</span>
                <span style={{ color: '#16a34a', fontWeight: 700 }}>{splitProgress.percent}%</span>
              </div>
              <div style={{
                width: '100%',
                height: '8px',
                backgroundColor: '#f1f5f9',
                borderRadius: '999px',
                overflow: 'hidden',
              }}>
                <div style={{
                  width: `${splitProgress.percent}%`,
                  height: '100%',
                  backgroundColor: '#16a34a',
                  borderRadius: '999px',
                  transition: 'width 0.2s ease-out',
                }} />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const IBK_DEPOSIT_RECEIPT_ROIS = [
  { id: 1, x: 47, y: 94, width: 1146, height: 295 },
  { id: 2, x: 47, y: 496, width: 1146, height: 295 },
  { id: 3, x: 47, y: 898, width: 1146, height: 295 },
  { id: 4, x: 47, y: 1299, width: 1146, height: 295 },
];

// 첨부된 국민은행 거래내역 PDF의 A4 2열 × 2단 배치
const KB_DEPOSIT_RECEIPT_ROIS = [
  { id: 1, x: 20, y: 32, width: 568, height: 792 },
  { id: 2, x: 640, y: 32, width: 568, height: 792 },
  { id: 3, x: 20, y: 900, width: 568, height: 792 },
  { id: 4, x: 640, y: 900, width: 568, height: 792 },
];

function detectDepositBank(page = {}) {
  const normalized = String(page.text || '').replace(/\s+/g, '').toUpperCase();
  if (normalized.includes('국민은행') || normalized.includes('KB국민')) return '국민은행';
  if (normalized.includes('기업은행') || normalized.includes('IBK')) return '기업은행';
  // 일부 은행 PDF는 은행명이 로고 이미지에만 있어 텍스트에 포함되지 않습니다.
  // 국민은행 양식은 페이지마다 제목이 좌우 두 열에 반복됩니다.
  const titlePositions = [...new Set(
    (page.textItems || [])
      .filter((item) => item.str.includes('거래내역상세보기'))
      .map((item) => Math.round(item.x / 10) * 10)
  )];
  if (titlePositions.length >= 2) return '국민은행';
  return '기업은행';
}

function cropDepositReceipt(dataUrl, roi) {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const factor = image.naturalWidth / 1240;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(roi.width * factor);
      canvas.height = Math.round(roi.height * factor);
      const context = canvas.getContext('2d');
      context?.drawImage(image, roi.x * factor, roi.y * factor, roi.width * factor, roi.height * factor, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.92));
    };
    image.onerror = () => resolve(null);
    image.src = dataUrl;
  });
}

const containerStyle = {
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  padding: '16px 20px',
  boxSizing: 'border-box',
  overflow: 'hidden',
  fontFamily: "'Outfit', 'Inter', -apple-system, sans-serif"
};

const headerBarStyle = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  marginBottom: '14px',
  paddingBottom: '10px',
  borderBottom: '1.5px solid #e2e8f0'
};

const grid3ColStyle = {
  flex: 1,
  display: 'grid',
  gridTemplateColumns: '260px 1fr 340px',
  gap: '14px',
  minHeight: 0,
  overflow: 'hidden'
};

const col1Style = {
  background: '#ffffff',
  border: '1.5px solid #e2e8f0',
  borderRadius: '12px',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden'
};

const col2Style = {
  background: '#ffffff',
  border: '1.5px solid #e2e8f0',
  borderRadius: '12px',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden'
};

const col3Style = {
  background: '#ffffff',
  border: '1.5px solid #e2e8f0',
  borderRadius: '12px',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden'
};

const panelHeaderStyle = {
  padding: '10px 14px',
  background: '#f8fafc',
  borderBottom: '1px solid #e2e8f0',
  fontWeight: 800,
  fontSize: '13px',
  color: '#1e293b',
  display: 'flex',
  alignItems: 'center'
};

const cropHeaderViewportStyle = {
  height: '110px',
  padding: '10px 12px',
  borderBottom: '1.5px solid #e2e8f0',
  background: '#ffffff',
  boxSizing: 'border-box'
};

const siteItemStyle = {
  padding: '10px 12px',
  borderRadius: '8px',
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  cursor: 'pointer',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  transition: 'all 0.15s ease'
};

const formLabelStyle = {
  display: 'block',
  fontSize: '12px',
  fontWeight: 800,
  color: '#475569'
};

const selectStyle = {
  width: '100%',
  padding: '6px 10px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  fontSize: '12px',
  marginTop: '4px',
  boxSizing: 'border-box'
};

const btnWebappStyle = {
  padding: '7px 12px',
  borderRadius: '6px',
  background: '#eff6ff',
  color: '#2563eb',
  border: '1px solid #bfdbfe',
  fontSize: '12px',
  fontWeight: 700,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  gap: '6px'
};

const btnVendorStyle = {
  padding: '7px 12px',
  borderRadius: '6px',
  background: '#f8fafc',
  color: '#475569',
  border: '1px solid #cbd5e1',
  fontSize: '12px',
  fontWeight: 700,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  gap: '6px'
};

const btnSaveMainStyle = {
  width: '100%',
  padding: '10px',
  borderRadius: '8px',
  background: '#16a34a',
  color: '#ffffff',
  border: 'none',
  fontSize: '13px',
  fontWeight: 800,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px'
};

export default DepositReceiptManagerView;
