import React, { useState, useRef, useMemo, useCallback } from 'react';
import { Upload, X, CheckCircle, FileText, AlertCircle, Loader2, Sparkles, ArrowRight, RefreshCw } from 'lucide-react';
import { getApiBase } from '../../../core/api/serverConfig';
import { CheongjuInvoiceFocusViewer } from './CheongjuInvoiceFocusViewer';

const SLOTS = [
  {
    key: 'waterQuality',
    title: '1. 수질검사 거래명세서',
    shortTitle: '1. 수질검사',
    vendor: '대신 / 지오이엔씨',
    spec: '85 × 50 mm',
    color: '#0284c7',
    bgLight: '#f0f9ff',
    borderColor: '#bae6fd',
  },
  {
    key: 'kit',
    title: '2. 수질분석 키트 거래명세서',
    shortTitle: '2. 분석 키트',
    vendor: '케이엠',
    spec: '85 × 50 mm',
    color: '#059669',
    bgLight: '#ecfdf5',
    borderColor: '#a7f3d0',
  },
  {
    key: 'chemical',
    title: '3. 약품 거래명세서',
    shortTitle: '3. 약품',
    vendor: '에이치디이앤씨',
    spec: '85 × 50 mm',
    color: '#7c3aed',
    bgLight: '#f5f3ff',
    borderColor: '#ddd6fe',
  },
];

const DEFAULT_CHEMICAL_ITEMS = [
  { name: '포도당 40%', unit: 'kg', qty: '1000', price: '860' },
  { name: 'PAC 17%', unit: 'kg', qty: '800', price: '760' },
  { name: '중탄산소다 98%', unit: 'kg', qty: '700', price: '820' },
  { name: '응집제', unit: 'kg', qty: '10', price: '5500' },
  { name: '알루민산소다 25%', unit: 'kg', qty: '700', price: '600' },
];

function getDefaultDateForYm(year, month) {
  const y = Number(year) || new Date().getFullYear();
  const m = Number(month) || (new Date().getMonth() + 1);
  const lastDay = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function toNumber(val) {
  const cleaned = String(val ?? '').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function formatWon(num) {
  return `${Math.round(num || 0).toLocaleString('ko-KR')}원`;
}

/**
 * 청주휴게소 3대 거래명세서(수질분석, 키트, 약품) 자동 생성 및 등록 모달
 * - 좌측: 해당 월 청주 계산서(작성일자·금액·품목 확대/드래그 확인)
 * - 우측: 날짜·금액(약품은 수량/단가) 직접 입력 → 엑셀 템플릿 자동 입력 및 PNG 이미지 추출 등록
 * - 기존 수동 JPG/PNG 업로드·드래그도 그대로 지원 (이오이앤씨 새 양식 수령 전 폴백)
 */
export function CheongjuStatementUploadModal({ isOpen, onClose, year, month, onGenerate, isGenerating }) {
  const [activeTab, setActiveTab] = useState('waterQuality');
  const [statements, setStatements] = useState({
    waterQuality: null,
    kit: null,
    chemical: null,
  });
  const [invoices, setInvoices] = useState({
    waterQuality: null,
    kit: null,
    chemical: null,
  });
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [generatingSlot, setGeneratingSlot] = useState(null);
  const [dragOverSlot, setDragOverSlot] = useState(null);
  // 탭별 계산서 자동 판독 상태: idle | loading | done | error
  const [extractStatus, setExtractStatus] = useState({
    waterQuality: 'idle',
    kit: 'idle',
    chemical: 'idle',
  });
  const extractedKeysRef = useRef(new Set());

  // 각 명세서별 엑셀 자동 입력 폼 상태
  const [formState, setFormState] = useState(() => {
    const defaultDate = getDefaultDateForYm(year, month);
    return {
      waterQuality: {
        date: defaultDate,
        mlssAmount: '104000',
        bodAmount: '0',
      },
      kit: {
        date: defaultDate,
        amount: '1766000',
      },
      chemical: {
        date: defaultDate,
        items: DEFAULT_CHEMICAL_ITEMS.map((item) => ({ ...item })),
      },
    };
  });

  const fileInputRefs = {
    waterQuality: useRef(null),
    kit: useRef(null),
    chemical: useRef(null),
  };

  // 모달 오픈 및 년/월 변경 시 기존 명세서 3종 + 참고 계산서 3종 상태 로드
  React.useEffect(() => {
    if (!isOpen) {
      setStatements((prev) => {
        Object.values(prev).forEach((item) => {
          if (item?.objectUrl) {
            try { URL.revokeObjectURL(item.objectUrl); } catch { /* ignore */ }
          }
        });
        return { waterQuality: null, kit: null, chemical: null };
      });
      setInvoices({ waterQuality: null, kit: null, chemical: null });
      setExtractStatus({ waterQuality: 'idle', kit: 'idle', chemical: 'idle' });
      extractedKeysRef.current.clear();
      return;
    }

    const defaultDate = getDefaultDateForYm(year, month);
    extractedKeysRef.current.clear();
    setExtractStatus({ waterQuality: 'idle', kit: 'idle', chemical: 'idle' });
    setFormState((prev) => ({
      waterQuality: { ...prev.waterQuality, date: defaultDate },
      kit: { ...prev.kit, date: defaultDate },
      chemical: { ...prev.chemical, date: defaultDate },
    }));

    let isCancelled = false;
    const fetchExisting = async () => {
      setLoadingStatus(true);
      setStatements((prev) => {
        Object.values(prev).forEach((item) => {
          if (item?.objectUrl) {
            try { URL.revokeObjectURL(item.objectUrl); } catch { /* ignore */ }
          }
        });
        return { waterQuality: null, kit: null, chemical: null };
      });
      try {
        const targetYm = `${year}${String(month).padStart(2, '0')}`;
        const res = await fetch(`${getApiBase()}/api/settlement/cheongju-statements-status?targetYm=${targetYm}`);
        if (!res.ok) return;
        const data = await res.json();
        if (isCancelled) return;
        if (data.success && data.statements) {
          const ts = Date.now();
          const previewBaseUrl = `${getApiBase()}/api/settlement/cheongju-statements-preview?targetYm=${targetYm}&t=${ts}`;
          const invoiceBaseUrl = `${getApiBase()}/api/settlement/cheongju-invoice-preview?targetYm=${targetYm}&t=${ts}`;

          const nextStatements = {
            waterQuality: data.statements.waterQuality?.exists ? {
              name: data.statements.waterQuality.fileName,
              path: data.statements.waterQuality.path,
              previewUrl: `${previewBaseUrl}&type=waterQuality`,
              isExisting: true,
            } : null,
            kit: data.statements.kit?.exists ? {
              name: data.statements.kit.fileName,
              path: data.statements.kit.path,
              previewUrl: `${previewBaseUrl}&type=kit`,
              isExisting: true,
            } : null,
            chemical: data.statements.chemical?.exists ? {
              name: data.statements.chemical.fileName,
              path: data.statements.chemical.path,
              previewUrl: `${previewBaseUrl}&type=chemical`,
              isExisting: true,
            } : null,
          };
          setStatements(nextStatements);

          if (data.invoices) {
            setInvoices({
              waterQuality: data.invoices.waterQuality?.exists ? {
                fileName: data.invoices.waterQuality.fileName,
                previewUrl: `${invoiceBaseUrl}&type=waterQuality`,
              } : null,
              kit: data.invoices.kit?.exists ? {
                fileName: data.invoices.kit.fileName,
                previewUrl: `${invoiceBaseUrl}&type=kit`,
              } : null,
              chemical: data.invoices.chemical?.exists ? {
                fileName: data.invoices.chemical.fileName,
                previewUrl: `${invoiceBaseUrl}&type=chemical`,
              } : null,
            });
          }

          // 아직 미등록인 첫 번째 탭으로 자동 포커스
          const firstMissing = SLOTS.find((s) => !nextStatements[s.key]);
          setActiveTab(firstMissing ? firstMissing.key : 'waterQuality');
        }
      } catch {
        return;
      } finally {
        if (!isCancelled) setLoadingStatus(false);
      }
    };
    fetchExisting();
    return () => {
      isCancelled = true;
    };
  }, [isOpen, year, month]);

  const activeSlot = useMemo(
    () => SLOTS.find((s) => s.key === activeTab) || SLOTS[0],
    [activeTab]
  );

  // 계산서 이미지에서 날짜·금액(약품 수량/단가)을 Gemini로 자동 판독해 입력창에 프리필
  const runInvoiceAutoExtract = useCallback(async (key, force = false) => {
    const ym = `${year}${String(month).padStart(2, '0')}`;
    const cacheId = `${ym}:${key}`;
    if (!force && extractedKeysRef.current.has(cacheId)) return;
    extractedKeysRef.current.add(cacheId);

    setExtractStatus((prev) => ({ ...prev, [key]: 'loading' }));
    try {
      const res = await fetch(
        `${getApiBase()}/api/settlement/cheongju-invoice-extract?targetYm=${ym}&type=${key}${force ? '&force=1' : ''}`
      );
      if (!res.ok) throw new Error('판독 요청 실패');
      const data = await res.json();
      if (!data.success || !data.extracted) {
        setExtractStatus((prev) => ({ ...prev, [key]: 'idle' }));
        return;
      }

      const ext = data.extracted;
      setFormState((prev) => {
        if (key === 'waterQuality') {
          return {
            ...prev,
            waterQuality: {
              date: ext.date || prev.waterQuality.date,
              mlssAmount: ext.mlssAmount !== undefined ? String(ext.mlssAmount) : prev.waterQuality.mlssAmount,
              bodAmount: ext.bodAmount !== undefined ? String(ext.bodAmount) : prev.waterQuality.bodAmount,
            },
          };
        }
        if (key === 'kit') {
          return {
            ...prev,
            kit: {
              date: ext.date || prev.kit.date,
              amount: ext.amount > 0 ? String(ext.amount) : prev.kit.amount,
            },
          };
        }
        if (key === 'chemical') {
          const nextItems = Array.isArray(ext.items) && ext.items.length > 0
            ? ext.items.map((item) => ({
                name: item.name,
                unit: item.unit || 'kg',
                qty: String(item.qty ?? 0),
                price: String(item.price ?? 0),
              }))
            : prev.chemical.items;
          return {
            ...prev,
            chemical: {
              date: ext.date || prev.chemical.date,
              items: nextItems,
            },
          };
        }
        return prev;
      });
      setExtractStatus((prev) => ({ ...prev, [key]: 'done' }));
    } catch {
      extractedKeysRef.current.delete(cacheId);
      setExtractStatus((prev) => ({ ...prev, [key]: 'error' }));
    }
  }, [year, month]);

  // 활성 탭에 아직 등록된 명세서가 없고 계산서가 로드된 경우에만 자동으로 1회 날짜·금액 판독 실행
  React.useEffect(() => {
    if (!isOpen) return;
    if (statements[activeTab]) return;
    if (!invoices[activeTab]) return;
    void runInvoiceAutoExtract(activeTab, false);
  }, [isOpen, activeTab, invoices, statements, runInvoiceAutoExtract]);

  // 실시간 합계 계산 미리보기
  const waterTotals = useMemo(() => {
    const bod = toNumber(formState.waterQuality.bodAmount);
    const mlss = toNumber(formState.waterQuality.mlssAmount);
    const supply = bod + mlss;
    const vat = Math.round(bod * 0.1) + Math.round(mlss * 0.1);
    const total = Math.round(bod * 1.1 + mlss * 1.1);
    return { bod, mlss, supply, vat, total };
  }, [formState.waterQuality]);

  const kitTotals = useMemo(() => {
    const supply = toNumber(formState.kit.amount);
    const vat = Math.round(supply * 0.1);
    return { supply, vat, total: supply + vat };
  }, [formState.kit]);

  const chemTotals = useMemo(() => {
    const supply = formState.chemical.items.reduce(
      (acc, item) => acc + toNumber(item.qty) * toNumber(item.price),
      0
    );
    const vat = Math.round(supply * 0.1);
    return { supply, vat, total: supply + vat };
  }, [formState.chemical]);

  if (!isOpen) return null;

  const targetYm = `${year}${String(month).padStart(2, '0')}`;

  // 기존 수동 이미지 선택/드롭 업로드
  const handleFileSelect = async (key, file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('이미지 파일(JPG, PNG 등)만 등록 가능합니다.');
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    setStatements((prev) => {
      if (prev[key]?.objectUrl) {
        try { URL.revokeObjectURL(prev[key].objectUrl); } catch { /* ignore */ }
      }
      return {
        ...prev,
        [key]: {
          file,
          name: file.name,
          size: file.size,
          previewUrl: objectUrl,
          objectUrl,
        },
      };
    });

    try {
      const formData = new FormData();
      formData.append('targetYm', targetYm);
      formData.append('file', file);
      const response = await fetch(`${getApiBase()}/api/settlement/cheongju-statements/${key}`, {
        method: 'POST',
        body: formData,
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || '명세서 저장에 실패했습니다.');

      const serverPreviewUrl = result.previewUrl
        ? `${getApiBase()}${result.previewUrl}${result.previewUrl.includes('&t=') ? '' : `&t=${Date.now()}`}`
        : objectUrl;

      setStatements((prev) => ({
        ...prev,
        [key]: {
          file,
          name: result.fileName,
          size: file.size,
          previewUrl: serverPreviewUrl,
          objectUrl,
        },
      }));
    } catch (err) {
      alert(err.message || '명세서 저장에 실패했습니다.');
    }
  };

  // 엑셀 템플릿 자동 입력 → PNG 추출 및 자동 등록
  const handleAutoGenerateStatement = async (key) => {
    if (generatingSlot) return;

    let body = { targetYm };
    if (key === 'waterQuality') {
      const { date, bodAmount, mlssAmount } = formState.waterQuality;
      if (!date) {
        alert('거래일자를 입력해 주세요.');
        return;
      }
      if (toNumber(bodAmount) <= 0 && toNumber(mlssAmount) <= 0) {
        alert('공급가액(MLSS 또는 BOD외 4항목)을 입력해 주세요.');
        return;
      }
      body = {
        targetYm,
        date,
        bodAmount: toNumber(bodAmount),
        mlssAmount: toNumber(mlssAmount),
      };
    } else if (key === 'kit') {
      const { date, amount } = formState.kit;
      if (!date || toNumber(amount) <= 0) {
        alert('거래일자와 공급가액을 입력해 주세요.');
        return;
      }
      body = {
        targetYm,
        date,
        amount: toNumber(amount),
      };
    } else if (key === 'chemical') {
      const { date, items } = formState.chemical;
      if (!date) {
        alert('거래일자를 입력해 주세요.');
        return;
      }
      body = {
        targetYm,
        date,
        chemicalItems: items.map((item) => ({
          name: item.name,
          unit: item.unit,
          qty: toNumber(item.qty),
          price: toNumber(item.price),
        })),
      };
    }

    setGeneratingSlot(key);
    try {
      const response = await fetch(`${getApiBase()}/api/settlement/cheongju-statements/${key}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || '엑셀에서 명세서 이미지 자동 생성에 실패했습니다.');
      }

      const serverPreviewUrl = `${getApiBase()}${result.previewUrl}${result.previewUrl.includes('&t=') ? '' : `&t=${Date.now()}`}`;
      setStatements((prev) => {
        if (prev[key]?.objectUrl) {
          try { URL.revokeObjectURL(prev[key].objectUrl); } catch { /* ignore */ }
        }
        return {
          ...prev,
          [key]: {
            name: result.fileName,
            previewUrl: serverPreviewUrl,
            isGenerated: true,
          },
        };
      });
    } catch (err) {
      alert(err.message || '명세서 자동 생성 중 오류가 발생했습니다.');
    } finally {
      setGeneratingSlot(null);
    }
  };

  const handleRemove = async (key) => {
    const current = statements[key];
    if (current?.objectUrl) {
      try { URL.revokeObjectURL(current.objectUrl); } catch { /* ignore */ }
    }
    setStatements((prev) => ({ ...prev, [key]: null }));
    if (fileInputRefs[key]?.current) {
      fileInputRefs[key].current.value = '';
    }

    try {
      await fetch(`${getApiBase()}/api/settlement/cheongju-statements/${key}?targetYm=${targetYm}`, {
        method: 'DELETE',
      });
    } catch (err) {
      console.warn('[CheongjuStatementUploadModal] 명세서 삭제 요청 경고:', err);
    }
  };

  const handleDrop = (e, key) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverSlot(null);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFileSelect(key, file);
  };

  const updateChemicalItem = (index, field, value) => {
    setFormState((prev) => ({
      ...prev,
      chemical: {
        ...prev.chemical,
        items: prev.chemical.items.map((item, i) => (i === index ? { ...item, [field]: value } : item)),
      },
    }));
  };

  const uploadedCount = Object.values(statements).filter(Boolean).length;
  const isAllUploaded = Boolean(statements.waterQuality && statements.kit && statements.chemical);
  const nextMissingSlot = SLOTS.find((s) => s.key !== activeTab && !statements[s.key]) || null;

  const activeStatement = statements[activeTab];
  const activeInvoice = invoices[activeTab];
  const isBusy = Boolean(generatingSlot || isGenerating);

  const handleSubmit = () => {
    if (!isAllUploaded || isBusy) return;
    onGenerate(statements);
  };

  return (
    <div style={modalOverlayStyle}>
      <div style={modalContentStyle}>
        {/* 모달 헤더 */}
        <div style={modalHeaderStyle}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '20px' }}>📑</span>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#0f172a' }}>
                청주휴게소 3대 거래명세서 작성·등록
              </h3>
              <span style={badgeStyle}>
                {year}년 {month}월분
              </span>
            </div>
            <p style={{ margin: '5px 0 0 0', fontSize: '12px', color: '#64748b' }}>
              왼쪽 계산서의 날짜·금액을 보고 입력하면 엑셀 양식에서 명세서 이미지를 자동 추출해 등록합니다. (기존 이미지 직접 업로드도 가능)
            </p>
          </div>
          <button onClick={onClose} disabled={isBusy} style={closeBtnStyle} title="닫기">
            <X size={20} />
          </button>
        </div>

        {/* 3개 명세서 탭 선택 바 */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', marginTop: '12px' }}>
          {SLOTS.map((slot) => {
            const isSelected = slot.key === activeTab;
            const isReady = Boolean(statements[slot.key]);
            return (
              <button
                key={slot.key}
                type="button"
                onClick={() => setActiveTab(slot.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: isSelected ? `2px solid ${slot.color}` : '1px solid #cbd5e1',
                  background: isSelected ? slot.bgLight : '#ffffff',
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'all 0.15s ease',
                  boxShadow: isSelected ? '0 2px 8px rgba(15, 23, 42, 0.08)' : 'none',
                }}
              >
                <div>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: isSelected ? slot.color : '#1e293b' }}>
                    {slot.shortTitle}
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                    {slot.vendor}
                  </div>
                </div>
                {isReady ? (
                  <span style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    color: '#047857',
                    background: '#d1fae5',
                    border: '1px solid #a7f3d0',
                    padding: '2px 8px',
                    borderRadius: '999px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                  }}>
                    <CheckCircle size={12} /> 완료
                  </span>
                ) : loadingStatus ? (
                  <span style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    color: '#475569',
                    background: '#f1f5f9',
                    border: '1px solid #cbd5e1',
                    padding: '2px 8px',
                    borderRadius: '999px',
                  }}>
                    확인 중...
                  </span>
                ) : (
                  <span style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    color: '#b45309',
                    background: '#fef3c7',
                    border: '1px solid #fde68a',
                    padding: '2px 8px',
                    borderRadius: '999px',
                  }}>
                    미등록
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 메인 작업 영역: 좌측(참고 계산서 확대 뷰어) + 우측(날짜/금액 입력 & 명세서 생성/미리보기) */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: '1.15fr 1fr',
          gap: '16px',
          marginTop: '14px',
          flex: 1,
          minHeight: '420px',
        }}>
          {/* 좌측: 해당 월 계산서 날짜·금액 확대 확인 뷰어 */}
          <CheongjuInvoiceFocusViewer
            key={`${activeTab}-${activeInvoice?.previewUrl || 'none'}`}
            src={activeInvoice?.previewUrl || null}
            fileName={activeInvoice?.fileName || ''}
            loading={loadingStatus}
            vendorLabel={activeSlot.vendor}
          />

          {/* 우측: 엑셀 자동 생성 입력폼 + 등록된 명세서 미리보기/수동 업로드 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', minHeight: 0 }}>
            {/* 1) 날짜·금액 입력 및 엑셀 자동 생성 카드 */}
            <div style={{
              border: `1.5px solid ${activeSlot.borderColor}`,
              background: '#ffffff',
              borderRadius: '10px',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span style={{ fontSize: '13px', fontWeight: 800, color: activeSlot.color }}>
                  {activeSlot.title}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {extractStatus[activeTab] === 'loading' && (
                    <span style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      color: '#2563eb',
                      background: '#eff6ff',
                      border: '1px solid #bfdbfe',
                      padding: '2px 7px',
                      borderRadius: '999px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                    }}>
                      <Loader2 size={11} style={{ animation: 'spin 1s linear infinite' }} />
                      계산서 읽는 중...
                    </span>
                  )}
                  {extractStatus[activeTab] === 'done' && (
                    <span style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      color: '#047857',
                      background: '#d1fae5',
                      border: '1px solid #a7f3d0',
                      padding: '2px 7px',
                      borderRadius: '999px',
                    }}>
                      ✓ 계산서 자동 입력됨
                    </span>
                  )}
                  {activeInvoice && (
                    <button
                      type="button"
                      onClick={() => void runInvoiceAutoExtract(activeTab, true)}
                      disabled={extractStatus[activeTab] === 'loading' || isBusy}
                      style={{
                        fontSize: '10px',
                        fontWeight: 700,
                        color: '#475569',
                        background: '#f8fafc',
                        border: '1px solid #cbd5e1',
                        borderRadius: '5px',
                        padding: '2px 7px',
                        cursor: extractStatus[activeTab] === 'loading' || isBusy ? 'not-allowed' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                      }}
                      title="계산서에서 날짜와 금액을 다시 읽어옵니다"
                    >
                      <RefreshCw size={10} />
                      다시 읽기
                    </button>
                  )}
                </div>
              </div>

              {/* 공통 거래일자 입력 */}
              <div style={{ display: 'grid', gridTemplateColumns: '92px 1fr', alignItems: 'center', gap: '8px' }}>
                <label style={labelStyle}>거래일자</label>
                <input
                  type="date"
                  value={formState[activeTab].date}
                  onChange={(e) => setFormState((prev) => ({
                    ...prev,
                    [activeTab]: { ...prev[activeTab], date: e.target.value },
                  }))}
                  style={inputStyle}
                />
              </div>

              {/* 타입별 금액 / 수량 입력 */}
              {activeTab === 'waterQuality' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '92px 1fr', alignItems: 'center', gap: '8px' }}>
                    <label style={labelStyle}>MLSS 공급가</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formState.waterQuality.mlssAmount}
                      onChange={(e) => setFormState((prev) => ({
                        ...prev,
                        waterQuality: { ...prev.waterQuality, mlssAmount: e.target.value.replace(/[^0-9,]/g, '') },
                      }))}
                      placeholder="예: 104000"
                      style={inputStyle}
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '92px 1fr', alignItems: 'center', gap: '8px' }}>
                    <label style={labelStyle}>5항목 공급가</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formState.waterQuality.bodAmount}
                      onChange={(e) => setFormState((prev) => ({
                        ...prev,
                        waterQuality: { ...prev.waterQuality, bodAmount: e.target.value.replace(/[^0-9,]/g, '') },
                      }))}
                      placeholder="MLSS만 있으면 0"
                      style={inputStyle}
                    />
                  </div>
                  <div style={calcSummaryStyle}>
                    <span>공급가액 <strong>{formatWon(waterTotals.supply)}</strong></span>
                    <span>세액 <strong>{formatWon(waterTotals.vat)}</strong></span>
                    <span style={{ color: activeSlot.color }}>합계 <strong>{formatWon(waterTotals.total)}</strong></span>
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', lineHeight: 1.4 }}>
                    ※ 수질분석 업체가 이오이앤씨(지오이엔씨)로 변경되어 새 양식을 수령하기 전이라면 아래에서 수동 이미지 등록도 가능합니다.
                  </div>
                </>
              )}

              {activeTab === 'kit' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '92px 1fr', alignItems: 'center', gap: '8px' }}>
                    <label style={labelStyle}>공급가액 (원)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formState.kit.amount}
                      onChange={(e) => setFormState((prev) => ({
                        ...prev,
                        kit: { ...prev.kit, amount: e.target.value.replace(/[^0-9,]/g, '') },
                      }))}
                      placeholder="예: 1766000"
                      style={inputStyle}
                    />
                  </div>
                  <div style={calcSummaryStyle}>
                    <span>공급가액 <strong>{formatWon(kitTotals.supply)}</strong></span>
                    <span>세액 <strong>{formatWon(kitTotals.vat)}</strong></span>
                    <span style={{ color: activeSlot.color }}>합계 <strong>{formatWon(kitTotals.total)}</strong></span>
                  </div>
                </>
              )}

              {activeTab === 'chemical' && (
                <>
                  <div style={{ border: '1px solid #e2e8f0', borderRadius: '6px', overflow: 'hidden' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', color: '#475569' }}>
                          <th style={thStyle}>품목</th>
                          <th style={{ ...thStyle, width: '74px', textAlign: 'right' }}>수량(kg)</th>
                          <th style={{ ...thStyle, width: '72px', textAlign: 'right' }}>단가(원)</th>
                          <th style={{ ...thStyle, width: '82px', textAlign: 'right' }}>공급가액</th>
                        </tr>
                      </thead>
                      <tbody>
                        {formState.chemical.items.map((item, idx) => {
                          const rowSum = toNumber(item.qty) * toNumber(item.price);
                          return (
                            <tr key={item.name} style={{ borderTop: '1px solid #f1f5f9' }}>
                              <td style={{ padding: '4px 6px', fontWeight: 600, color: '#1e293b' }}>{item.name}</td>
                              <td style={{ padding: '3px 4px' }}>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={item.qty}
                                  onChange={(e) => updateChemicalItem(idx, 'qty', e.target.value.replace(/[^0-9,]/g, ''))}
                                  style={miniNumInputStyle}
                                />
                              </td>
                              <td style={{ padding: '3px 4px' }}>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={item.price}
                                  onChange={(e) => updateChemicalItem(idx, 'price', e.target.value.replace(/[^0-9,]/g, ''))}
                                  style={miniNumInputStyle}
                                />
                              </td>
                              <td style={{ padding: '4px 6px', textAlign: 'right', fontWeight: 600, color: '#334155' }}>
                                {rowSum.toLocaleString('ko-KR')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div style={calcSummaryStyle}>
                    <span>공급가액 <strong>{formatWon(chemTotals.supply)}</strong></span>
                    <span>세액 <strong>{formatWon(chemTotals.vat)}</strong></span>
                    <span style={{ color: activeSlot.color }}>합계 <strong>{formatWon(chemTotals.total)}</strong></span>
                  </div>
                </>
              )}

              {/* 자동 생성 실행 버튼 */}
              <button
                type="button"
                onClick={() => handleAutoGenerateStatement(activeTab)}
                disabled={isBusy}
                style={{
                  width: '100%',
                  padding: '9px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: generatingSlot === activeTab ? '#94a3b8' : activeSlot.color,
                  color: '#ffffff',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: isBusy ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  boxShadow: '0 2px 6px rgba(15, 23, 42, 0.14)',
                }}
              >
                {generatingSlot === activeTab ? (
                  <>
                    <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                    엑셀 입력 및 명세서 이미지 추출 중...
                  </>
                ) : (
                  <>
                    <Sparkles size={15} />
                    엑셀에서 명세서 이미지 자동 생성·등록
                  </>
                )}
              </button>
            </div>

            {/* 2) 등록된 명세서 미리보기 또는 수동 파일 업로드 영역 */}
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOverSlot(activeTab); }}
              onDragLeave={() => setDragOverSlot(null)}
              onDrop={(e) => handleDrop(e, activeTab)}
              style={{
                flex: 1,
                border: `2px dashed ${dragOverSlot === activeTab ? activeSlot.color : (activeStatement ? activeSlot.borderColor : '#cbd5e1')}`,
                borderRadius: '10px',
                background: activeStatement ? activeSlot.bgLight : '#f8fafc',
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                minHeight: '165px',
              }}
            >
              <input
                type="file"
                accept="image/*"
                ref={fileInputRefs[activeTab]}
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileSelect(activeTab, f);
                }}
              />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: '#475569' }}>
                  등록된 명세서 미리보기
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => fileInputRefs[activeTab].current?.click()}
                    disabled={isBusy}
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      color: activeSlot.color,
                      background: '#ffffff',
                      border: `1px solid ${activeSlot.borderColor}`,
                      borderRadius: '5px',
                      padding: '2px 8px',
                      cursor: 'pointer',
                    }}
                  >
                    직접 이미지 올리기
                  </button>
                  {activeStatement && (
                    <button
                      type="button"
                      onClick={() => handleRemove(activeTab)}
                      disabled={isBusy}
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        color: '#dc2626',
                        background: '#ffffff',
                        border: '1px solid #fecaca',
                        borderRadius: '5px',
                        padding: '2px 7px',
                        cursor: 'pointer',
                      }}
                    >
                      삭제
                    </button>
                  )}
                </div>
              </div>

              {activeStatement ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                  <div style={{
                    flex: 1,
                    minHeight: '125px',
                    maxHeight: '165px',
                    background: '#ffffff',
                    borderRadius: '6px',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden',
                  }}>
                    <img
                      key={activeStatement.previewUrl}
                      src={activeStatement.previewUrl}
                      alt={activeSlot.title}
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px', color: '#334155' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '240px', fontWeight: 600 }} title={activeStatement.name}>
                      📄 {activeStatement.name}
                    </span>
                    <span style={{ color: '#059669', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                      <CheckCircle size={12} /> 자동 저장됨
                    </span>
                  </div>
                </div>
              ) : (
                <div
                  onClick={() => fileInputRefs[activeTab].current?.click()}
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    color: '#64748b',
                    minHeight: '120px',
                  }}
                >
                  <Upload size={24} style={{ color: activeSlot.color, marginBottom: '6px' }} />
                  <span style={{ fontSize: '12px', fontWeight: 600, color: '#334155' }}>
                    위 버튼으로 자동 생성하거나 이미지를 여기에 드래그하세요
                  </span>
                  <span style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                    JPG, PNG 직접 업로드 지원
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 모달 푸터 */}
        <div style={modalFooterStyle}>
          <div style={{ fontSize: '12px', color: isAllUploaded ? '#059669' : '#64748b', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
            {isAllUploaded ? (
              <>
                <CheckCircle size={16} style={{ color: '#059669' }} />
                3개 명세서가 모두 준비되었습니다. 청주 정산서 한글파일을 바로 생성할 수 있습니다.
              </>
            ) : loadingStatus ? (
              <>
                <Loader2 size={16} style={{ color: '#2563eb', animation: 'spin 1s linear infinite' }} />
                기존에 저장된 명세서를 확인하는 중입니다...
              </>
            ) : (
              <>
                <AlertCircle size={16} style={{ color: '#f59e0b' }} />
                3개 명세서를 모두 등록해 주세요. ({uploadedCount}/3 완료)
              </>
            )}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {nextMissingSlot && activeStatement && (
              <button
                type="button"
                onClick={() => setActiveTab(nextMissingSlot.key)}
                disabled={isBusy}
                style={{
                  padding: '8px 14px',
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  border: '1px solid #bfdbfe',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                다음 ({nextMissingSlot.shortTitle}) <ArrowRight size={14} />
              </button>
            )}
            <button onClick={onClose} disabled={isBusy} style={cancelBtnStyle}>
              취소
            </button>
            <button
              onClick={handleSubmit}
              disabled={!isAllUploaded || isBusy}
              style={submitBtnStyle(isAllUploaded, isBusy)}
            >
              {isGenerating ? (
                <>
                  <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                  청주 정산서 한글파일 작성 중...
                </>
              ) : (
                <>
                  <FileText size={16} />
                  ✨ 청주 정산서 한글파일 작성하기
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// 스타일 정의
const modalOverlayStyle = {
  position: 'fixed',
  top: 0, left: 0, right: 0, bottom: 0,
  background: 'rgba(15, 23, 42, 0.65)',
  backdropFilter: 'blur(3px)',
  zIndex: 10000,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '16px',
};

const modalContentStyle = {
  background: '#ffffff',
  borderRadius: '16px',
  width: '100%',
  maxWidth: '1120px',
  boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
  padding: '20px 24px',
  display: 'flex',
  flexDirection: 'column',
  maxHeight: '92vh',
  overflowY: 'auto',
};

const modalHeaderStyle = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  borderBottom: '1px solid #f1f5f9',
  paddingBottom: '12px',
};

const badgeStyle = {
  background: '#eff6ff',
  color: '#2563eb',
  padding: '2px 8px',
  borderRadius: '12px',
  fontSize: '12px',
  fontWeight: 700,
  border: '1px solid #bfdbfe',
};

const closeBtnStyle = {
  background: 'transparent',
  border: 'none',
  color: '#64748b',
  cursor: 'pointer',
  padding: '4px',
  borderRadius: '6px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const labelStyle = {
  fontSize: '12px',
  fontWeight: 700,
  color: '#334155',
};

const inputStyle = {
  width: '100%',
  padding: '6px 10px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  fontSize: '13px',
  fontWeight: 600,
  color: '#0f172a',
  boxSizing: 'border-box',
  outline: 'none',
};

const miniNumInputStyle = {
  width: '100%',
  padding: '3px 5px',
  borderRadius: '4px',
  border: '1px solid #cbd5e1',
  fontSize: '11px',
  fontWeight: 600,
  textAlign: 'right',
  color: '#0f172a',
  boxSizing: 'border-box',
};

const thStyle = {
  padding: '5px 6px',
  textAlign: 'left',
  fontWeight: 700,
  fontSize: '11px',
};

const calcSummaryStyle = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '6px 10px',
  borderRadius: '6px',
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  fontSize: '11px',
  color: '#475569',
};

const modalFooterStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  borderTop: '1px solid #f1f5f9',
  paddingTop: '14px',
  marginTop: '14px',
};

const cancelBtnStyle = {
  padding: '8px 16px',
  background: '#f1f5f9',
  color: '#475569',
  border: '1px solid #cbd5e1',
  borderRadius: '8px',
  fontSize: '13px',
  fontWeight: 600,
  cursor: 'pointer',
};

const submitBtnStyle = (enabled, isBusy) => ({
  padding: '8px 20px',
  background: enabled ? '#4f46e5' : '#cbd5e1',
  color: '#ffffff',
  border: 'none',
  borderRadius: '8px',
  fontSize: '13px',
  fontWeight: 700,
  cursor: enabled && !isBusy ? 'pointer' : 'not-allowed',
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  boxShadow: enabled ? '0 4px 6px -1px rgba(79, 70, 229, 0.25)' : 'none',
  transition: 'all 0.15s ease',
});
