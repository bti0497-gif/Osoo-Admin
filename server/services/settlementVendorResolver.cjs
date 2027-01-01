'use strict';

/**
 * settlementVendorResolver.cjs
 * =====================================================================
 * 구글 시트(Wastewater_Vendors + Wastewater_Site_Settlement_Vendors)에 등록된
 * 현장별·카테고리별 거래처명/단축명을 동적으로 조회하여 정산서 계산서·입금표
 * 파일 매칭 키워드를 생성하는 공용 모듈.
 *
 * [우선순위]
 * 1) 해당 현장에 지정된 거래처 (short_name → company_name → 원본 토큰)
 * 2) 같은 카테고리의 전체 활성 거래처 (과거 월 정산 시 이전 업체명 자동 호환)
 * 3) 오프라인/시트 장애 대비 기본 폴백 키워드
 * =====================================================================
 */

const { getVendors } = require('./vendorsSheetsService.cjs');
const { getSiteSettlementVendors } = require('./siteSettlementVendorsSheetsService.cjs');

const CACHE_TTL_MS = 3 * 60 * 1000; // 3분 캐시

const DEFAULT_FALLBACK_KEYWORDS = {
  water: ['지오', '이오', '대신', '수질분석', '수질', '자가측정'],
  kit: ['케이엠', '분석키트', '키트', '시약'],
  medicine: ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일과학', '영일', '약품'],
  sludge: ['슬러지', '분뇨'],
};

const CATEGORY_CONFIG = {
  water: {
    sheetCategoryKeywords: ['수질', '분석'],
    mappingFields: ['water_vendor_id'],
  },
  kit: {
    sheetCategoryKeywords: ['키트', '시약'],
    mappingFields: ['kit_vendor_id'],
  },
  medicine: {
    sheetCategoryKeywords: ['약품'],
    mappingFields: ['medicine_vendor_id'],
  },
  sludge: {
    sheetCategoryKeywords: ['슬러지', '분뇨', '청소'],
    mappingFields: ['sludge_vendor_id_1', 'sludge_vendor_id_2'],
  },
};

let cacheData = {
  vendors: [],
  mappings: [],
  fetchedAt: 0,
};

function clearVendorResolverCache() {
  cacheData = { vendors: [], mappings: [], fetchedAt: 0 };
}

function normalizeCompact(str) {
  return String(str || '')
    .replace(/[\s\-_/()（）\[\]]/g, '')
    .toLowerCase();
}

function isInternalVendorId(token) {
  return /^vendor_\d+$/i.test(String(token || '').trim());
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pushUniqueKeywords(target, values) {
  const seen = new Set(target.map((v) => v.toLowerCase()));
  for (const raw of values) {
    const kw = String(raw || '').trim();
    if (!kw || isInternalVendorId(kw)) continue;
    const key = kw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      target.push(kw);
    }
  }
}

async function loadSheetData(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cacheData.fetchedAt > 0 && (now - cacheData.fetchedAt < CACHE_TTL_MS)) {
    return cacheData;
  }

  try {
    const [vendors, mappings] = await Promise.all([
      getVendors({ forceRefresh }).catch(() => cacheData.vendors || []),
      getSiteSettlementVendors().catch(() => cacheData.mappings || []),
    ]);
    cacheData = {
      vendors: Array.isArray(vendors) ? vendors : [],
      mappings: Array.isArray(mappings) ? mappings : [],
      fetchedAt: now,
    };
  } catch (err) {
    console.warn('[settlementVendorResolver] 구글 시트 거래처/매핑 로드 실패 (캐시/기본값 사용):', err.message);
  }

  return cacheData;
}

function findMatchingSiteMapping(mappings, { siteId, siteName } = {}) {
  if (!Array.isArray(mappings) || mappings.length === 0) return null;

  const cleanId = String(siteId || '').trim();
  if (cleanId) {
    const byId = mappings.find((m) => String(m.site_id || '').trim() === cleanId);
    if (byId) return byId;
  }

  const rawName = String(siteName || '').trim();
  if (!rawName) return null;

  // 1) 정확 일치
  const exact = mappings.find((m) => String(m.site_name || '').trim() === rawName);
  if (exact) return exact;

  // 2) 공백/괄호 정규화 일치
  const compactTarget = normalizeCompact(rawName);
  const byCompact = mappings.find((m) => normalizeCompact(m.site_name) === compactTarget);
  if (byCompact) return byCompact;

  // 3) 부분 포함 일치 (방향 키워드가 있으면 방향까지 일치해야 함)
  const dirMatch = rawName.match(/(서울|부산|강릉|인천|양양|평택|목포|양평|창원|상주|울산|포항|제천|춘천)/);
  const targetDir = dirMatch ? dirMatch[1] : '';
  const stem = compactTarget
    .replace(/휴게소|방향|고인돌|영남루|예당호/g, '')
    .replace(/(서울|부산|강릉|인천|양양|평택|목포|양평|창원|상주|울산|포항|제천|춘천)/g, '');

  if (!stem) return null;

  return mappings.find((m) => {
    const candidateCompact = normalizeCompact(m.site_name);
    if (!candidateCompact.includes(stem)) return false;
    if (targetDir && !candidateCompact.includes(targetDir)) return false;
    return true;
  }) || null;
}

function resolveTokenToKeywords(token, vendors) {
  const raw = String(token || '').trim();
  if (!raw) return [];

  const cleanToken = normalizeCompact(raw);
  const matched = (vendors || []).filter((v) => {
    const candidates = [v.vendor_id, v.id, v.short_name, v.company_name]
      .map((s) => normalizeCompact(s))
      .filter(Boolean);
    return candidates.some((c) => c === cleanToken || c.includes(cleanToken) || cleanToken.includes(c));
  });

  const out = [];
  for (const v of matched) {
    // 파일명에 실제로 저장되는 단축명(short_name)을 1순위로 배치
    pushUniqueKeywords(out, [v.short_name, v.company_name]);
  }
  pushUniqueKeywords(out, [raw]);
  return out;
}

function buildKeywordsForCategory(categoryKey, mapping, vendors) {
  const cfg = CATEGORY_CONFIG[categoryKey];
  if (!cfg) return [];

  const keywords = [];

  // 1순위: 구글 시트에서 해당 현장에 직접 지정된 업체
  if (mapping) {
    for (const field of cfg.mappingFields) {
      const token = mapping[field];
      if (token) {
        pushUniqueKeywords(keywords, resolveTokenToKeywords(token, vendors));
      }
    }
  }

  // 2순위: 같은 카테고리에 등록된 전체 활성 업체 (과거 월 이전 업체 파일 자동 호환)
  for (const v of vendors || []) {
    const cat = String(v.category || '').toLowerCase();
    const isSameCategory = cfg.sheetCategoryKeywords.some((kw) => cat.includes(kw));
    if (isSameCategory) {
      pushUniqueKeywords(keywords, [v.short_name, v.company_name]);
    }
  }

  // 3순위: 오프라인/기본 폴백 키워드
  pushUniqueKeywords(keywords, DEFAULT_FALLBACK_KEYWORDS[categoryKey] || []);

  return keywords;
}

function computeResultFromData(data, { siteId, siteName } = {}) {
  const mapping = findMatchingSiteMapping(data.mappings, { siteId, siteName });
  return {
    water: buildKeywordsForCategory('water', mapping, data.vendors),
    kit: buildKeywordsForCategory('kit', mapping, data.vendors),
    medicine: buildKeywordsForCategory('medicine', mapping, data.vendors),
    sludge: buildKeywordsForCategory('sludge', mapping, data.vendors),
    mapping,
  };
}

/**
 * 현장별 정산 업체 키워드 비동기 조회 (구글 시트 실시간 반영, 3분 캐시)
 */
async function getSiteVendorKeywords({ siteId, siteName, forceRefresh = false } = {}) {
  const data = await loadSheetData(forceRefresh);
  return computeResultFromData(data, { siteId, siteName });
}

/**
 * 동기 호출이 필요한 경로용 캐시 기반 조회 (캐시가 비어 있으면 기본 폴백 반환)
 */
function getCachedSiteVendorKeywords({ siteId, siteName } = {}) {
  return computeResultFromData(cacheData, { siteId, siteName });
}

/**
 * 키워드 배열 → 안전한 정규식 alternation 문자열 ("지오|지오이앤씨|대신|...")
 */
function buildVendorPattern(keywords) {
  const cleaned = (Array.isArray(keywords) ? keywords : [])
    .map((k) => String(k || '').trim())
    .filter(Boolean)
    .map(escapeRegex);
  return cleaned.length > 0 ? cleaned.join('|') : '(?!)';
}

/**
 * 키워드 배열 → 대소문자 무시 정규식 /(?:지오|지오이앤씨|대신)/i
 */
function buildVendorRegex(keywords) {
  return new RegExp(`(?:${buildVendorPattern(keywords)})`, 'i');
}

/**
 * 우선순위 키워드 목록 순서대로 탐색 함수를 호출하고 중복 제거된 전체 목록 반환
 */
function findAllByKeywords(keywords, finderFn) {
  const merged = [];
  const seen = new Set();
  for (const kw of keywords || []) {
    const items = finderFn(kw) || [];
    for (const item of items) {
      if (!item) continue;
      const key = typeof item === 'string' ? item.toLowerCase() : String(item);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
  }
  return merged;
}

module.exports = {
  getSiteVendorKeywords,
  getCachedSiteVendorKeywords,
  clearVendorResolverCache,
  buildVendorPattern,
  buildVendorRegex,
  findAllByKeywords,
  DEFAULT_FALLBACK_KEYWORDS,
};
