export const DEPOSIT_PREVIEW_STORAGE_KEY = 'osoo_deposit_receipt_preview_regions_v1';

export const DEFAULT_DEPOSIT_PREVIEW_REGIONS = {
  // 국민은행(세로형 2×2 분할): 핵심 거래내역 표 영역(고객명~내 통장 표시)이 처음부터 크게 보이도록 기본 확대
  국민은행: { xPct: 4, yPct: 16, wPct: 92, hPct: 55 },
  // 기업은행(가로형 4줄 분할): 전체가 잘 보이도록 기본 전체 표시 (확대/이동 시 기억)
  기업은행: { xPct: 0, yPct: 0, wPct: 100, hPct: 100 },
};

export const FULL_VIEW_REGION = { xPct: 0, yPct: 0, wPct: 100, hPct: 100 };

function round2(value) {
  return Math.round(value * 100) / 100;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeDepositRegion(region, fallback = FULL_VIEW_REGION) {
  const base = fallback || FULL_VIEW_REGION;
  const wPct = clamp(Number(region?.wPct) || base.wPct || 100, 12, 120);
  const hPct = clamp(Number(region?.hPct) || base.hPct || 100, 8, 120);
  const rawX = Number.isFinite(Number(region?.xPct)) ? Number(region.xPct) : (base.xPct ?? 0);
  const rawY = Number.isFinite(Number(region?.yPct)) ? Number(region.yPct) : (base.yPct ?? 0);

  const centerX = clamp(rawX + wPct / 2, 0, 100);
  const centerY = clamp(rawY + hPct / 2, 0, 100);

  return {
    xPct: round2(centerX - wPct / 2),
    yPct: round2(centerY - hPct / 2),
    wPct: round2(wPct),
    hPct: round2(hPct),
  };
}

export function loadSavedDepositPreviewRegions() {
  try {
    const raw = localStorage.getItem(DEPOSIT_PREVIEW_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DEPOSIT_PREVIEW_REGIONS };
    const parsed = JSON.parse(raw);
    return {
      국민은행: normalizeDepositRegion(parsed?.국민은행, DEFAULT_DEPOSIT_PREVIEW_REGIONS.국민은행),
      기업은행: normalizeDepositRegion(parsed?.기업은행, DEFAULT_DEPOSIT_PREVIEW_REGIONS.기업은행),
    };
  } catch {
    return { ...DEFAULT_DEPOSIT_PREVIEW_REGIONS };
  }
}

export function saveDepositPreviewRegions(regions) {
  try {
    localStorage.setItem(DEPOSIT_PREVIEW_STORAGE_KEY, JSON.stringify(regions));
  } catch (err) {
    console.warn('[depositPreviewConfig] 확대 위치 저장 실패:', err);
  }
}
