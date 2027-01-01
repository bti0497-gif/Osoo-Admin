'use strict';

/**
 * 횡성휴게소(강릉방향 / 인천방향) 한글(HWPX) 정산 서류 자동 생성 서비스
 *
 * [양식 1: 유입량 공문 + 당월 1일·말일 일일운영일지]
 * - 공용 템플릿: template_hoengseong_inflow.hwpx
 * - OWPML (ZIP + XML) 다이렉트 바인딩 엔진 (COM-free)
 * - Page 1: 유입량 공문 (표 1 문서정보, 본문 제목·내역, 표 2 <M월 유입량 상세내역>)
 * - Page 2: 당월 1일 일일운영일지 (표 3)
 * - Page 3: 당월 말일 일일운영일지 (표 4, 표 3과 동일 구조 — XML 표/셀 좌표로 직접 주입)
 * - 저장 위치: 바탕 화면 > 월정산 > 횡성마감자료 > {YYYYMM} > {yy}.{M}월 유입량공문 횡성({강릉|인천}).hwpx
 */

const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const sharp = require('sharp');
const { BigQuery } = require('@google-cloud/bigquery');
const { resolveTemplateFilePath, ensureTemplateFileAsync } = require('./settlementService.cjs');
const { ensureSettlementEvidence, getEvidenceCacheDir } = require('./settlementEvidenceSyncService.cjs');
const { getMonthlyPhotoSummary } = require('./photoExportService.cjs');
const { downloadDriveFileBuffer } = require('./driveService.cjs');
const { getSiteVendorKeywords, buildVendorRegex } = require('./settlementVendorResolver.cjs');

const KEY_FILE = path.join(__dirname, '../config/work-jindan-194620a46d59.json');
const DATASET = 'daily_log_system';
const BQ_LOCATION = 'asia-northeast3';
const TEMPLATE_FILE_NAME = 'template_hoengseong_inflow.hwpx';
const KIT_MED_TEMPLATE_FILE_NAME = 'template_hoengseong_kit_med.hwpx';
const WEEKDAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

const SITES_CONFIG = {
  hoengseong_gangneung: {
    id: 'hoengseong_gangneung',
    siteId: '2d9a561b-af84-4445-baf0-a79ea2409163',
    name: '횡성휴게소(강릉방향)',
    shortName: '횡성(강릉)',
    dirLabel: '강릉',
    recipient: '(주)케이알산업대표이사',
    reference: '횡성하행 휴게소소장, 관리팀장',
    referenceDir: '횡성하행',
    flowMap: {
      inflow: '유입유량계',
      outflow: '방류유량계',
      internalReturn: '내부반송유량계1',
      externalReturn: '외부반송유량계1',
      excessSludge: null,
      sludgeExport: '슬러지',
    },
  },
  hoengseong_incheon: {
    id: 'hoengseong_incheon',
    siteId: '2c4866e5-2dc3-468d-9098-459376918b19',
    name: '횡성휴게소(인천방향)',
    shortName: '횡성(인천)',
    dirLabel: '인천',
    recipient: '(주)대주산업대표이사',
    reference: '횡성상행 휴게소소장, 관리팀장',
    referenceDir: '횡성상행',
    flowMap: {
      inflow: '유입유량계',
      outflow: '방류유량계',
      internalReturn: '내부반송유량계',
      externalReturn: null,
      excessSludge: null,
      sludgeExport: '슬러지',
    },
  },
};

function getSiteCfg(dirParam) {
  const norm = String(dirParam || '').toLowerCase();
  if (norm.includes('incheon') || norm.includes('인천')) {
    return SITES_CONFIG.hoengseong_incheon;
  }
  return SITES_CONFIG.hoengseong_gangneung;
}

function getBigQueryClient() {
  return new BigQuery({ projectId: 'work-jindan', keyFilename: KEY_FILE });
}

function findDesktopDirectories() {
  const home = process.env.USERPROFILE || 'C:\\Users\\ASUS';
  const dirs = [
    path.join(home, 'OneDrive', '바탕 화면'),
    path.join(home, 'Desktop'),
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, '바탕 화면'),
  ];
  return dirs.filter((d) => fs.existsSync(d));
}

function getPrimaryDesktop() {
  const dirs = findDesktopDirectories();
  return dirs[0] || path.join(process.env.USERPROFILE || 'C:\\Users\\ASUS', 'Desktop');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtNum(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '-';
  const rounded = Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : Number(v.toFixed(1));
  return rounded.toLocaleString('ko-KR');
}

function fmtPos(v) {
  const n = toNum(v);
  if (n === null || n <= 0) return '-';
  return fmtNum(n);
}

function formatDateYmd(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function getPrevMonthLastDate(year, month) {
  const prevLast = new Date(year, month - 1, 0);
  return formatDateYmd(prevLast.getFullYear(), prevLast.getMonth() + 1, prevLast.getDate());
}

function formatDailyLogDateLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  const wd = WEEKDAY_NAMES[new Date(y, m - 1, d).getDay()];
  return `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')} (${wd})`;
}

function normalizeDateField(val) {
  if (!val) return '';
  if (typeof val === 'object' && val.value) return String(val.value).slice(0, 10);
  return String(val).slice(0, 10);
}

/**
 * BigQuery에서 연간 누계 산출에 필요한 데이터 일괄 조회 및 1일/말일 요약 생성
 */
async function fetchHoengseongData(cfg, year, month) {
  const numYear = parseInt(year, 10);
  const numMonth = parseInt(month, 10);
  const mm = String(numMonth).padStart(2, '0');
  const daysInMonth = new Date(numYear, numMonth, 0).getDate();
  const ddLast = String(daysInMonth).padStart(2, '0');

  const ytdStart = `${numYear}-01-01`;
  const prevMonthLast = getPrevMonthLastDate(numYear, numMonth);
  const monthFirst = `${numYear}-${mm}-01`;
  const monthLast = `${numYear}-${mm}-${ddLast}`;
  const queryStart = prevMonthLast < ytdStart ? prevMonthLast : ytdStart;

  const bq = getBigQueryClient();
  const params = { sid: cfg.siteId, queryStart, monthLast };

  const [flowRows] = await bq.query({
    query: `
      SELECT CAST(date AS STRING) AS date, type, raw_value, calculated_flow, sludge_export, author
      FROM \`${DATASET}.flow_readings\`
      WHERE site_id = @sid
        AND date BETWEEN @queryStart AND @monthLast
        AND NOT REGEXP_CONTAINS(type, r'_(flow|purchase|usage|inventory)$')
      ORDER BY date ASC, uploaded_at ASC, created_at ASC
    `,
    params,
    location: BQ_LOCATION,
  });

  const [medRows] = await bq.query({
    query: `
      SELECT CAST(date AS STRING) AS date, medicine_name, purchase_amount, usage_amount, current_inventory, author
      FROM \`${DATASET}.medicine_logs\`
      WHERE site_id = @sid
        AND date BETWEEN @queryStart AND @monthLast
        AND NOT REGEXP_CONTAINS(medicine_name, r'_(flow|purchase|usage|inventory)$')
      ORDER BY date ASC, uploaded_at ASC, created_at ASC
    `,
    params,
    location: BQ_LOCATION,
  });

  const [kitRows] = await bq.query({
    query: `
      SELECT CAST(date AS STRING) AS date, kit_name, purchase_amount, usage_amount, current_inventory, author
      FROM \`${DATASET}.kit_logs\`
      WHERE site_id = @sid
        AND date BETWEEN @queryStart AND @monthLast
        AND NOT REGEXP_CONTAINS(kit_name, r'_(flow|purchase|usage|inventory)$')
      ORDER BY date ASC, uploaded_at ASC, created_at ASC
    `,
    params,
    location: BQ_LOCATION,
  });

  // (date, type/name) 중복 제거 — 슬러지는 일별 반출 합산 지원
  const flowByDateType = new Map();
  const sludgeByDate = new Map();
  const authorsByDate = new Map();

  for (const r of flowRows) {
    const d = normalizeDateField(r.date);
    if (!d) continue;
    if (r.author) authorsByDate.set(d, String(r.author).trim());
    if (r.type === '슬러지') {
      const prev = sludgeByDate.get(d) || 0;
      sludgeByDate.set(d, prev + (toNum(r.sludge_export) || 0));
    } else if (r.type) {
      flowByDateType.set(`${d}|${r.type}`, {
        date: d,
        type: r.type,
        raw_value: toNum(r.raw_value),
        calculated_flow: toNum(r.calculated_flow),
      });
    }
  }

  const medByDateName = new Map();
  for (const r of medRows) {
    const d = normalizeDateField(r.date);
    if (!d || !r.medicine_name) continue;
    if (r.author && !authorsByDate.has(d)) authorsByDate.set(d, String(r.author).trim());
    medByDateName.set(`${d}|${r.medicine_name}`, {
      date: d,
      name: r.medicine_name,
      purchase: toNum(r.purchase_amount),
      usage: toNum(r.usage_amount),
      inventory: toNum(r.current_inventory),
    });
  }

  const kitByDateName = new Map();
  for (const r of kitRows) {
    const d = normalizeDateField(r.date);
    if (!d || !r.kit_name) continue;
    if (r.author && !authorsByDate.has(d)) authorsByDate.set(d, String(r.author).trim());
    kitByDateName.set(`${d}|${r.kit_name}`, {
      date: d,
      name: r.kit_name,
      purchase: toNum(r.purchase_amount),
      usage: toNum(r.usage_amount),
      inventory: toNum(r.current_inventory),
    });
  }

  const findMonthFallbackAuthor = () => {
    const dates = [...authorsByDate.keys()].filter((d) => d >= monthFirst && d <= monthLast).sort();
    for (let i = dates.length - 1; i >= 0; i--) {
      const a = authorsByDate.get(dates[i]);
      if (a) return a;
    }
    return '박승진';
  };
  const fallbackAuthor = findMonthFallbackAuthor();

  const allFlowList = [...flowByDateType.values()].sort((a, b) => a.date.localeCompare(b.date));
  const allMedList = [...medByDateName.values()].sort((a, b) => a.date.localeCompare(b.date));
  const allKitList = [...kitByDateName.values()].sort((a, b) => a.date.localeCompare(b.date));

  const buildFlowRow = (meterType, targetDate) => {
    if (!meterType) {
      return { prevRaw: null, currRaw: null, daily: null, monthly: null, yearly: null, text: ['-', '-', '-', '-', '-'] };
    }
    const todayRow = flowByDateType.get(`${targetDate}|${meterType}`) || null;
    const prevCandidates = allFlowList.filter((x) => x.type === meterType && x.date < targetDate);
    const prevRow = prevCandidates.length ? prevCandidates[prevCandidates.length - 1] : null;

    const currRaw = todayRow?.raw_value ?? null;
    let prevRaw = prevRow?.raw_value ?? null;
    if (prevRaw === null && currRaw !== null && todayRow?.calculated_flow !== null) {
      prevRaw = currRaw - todayRow.calculated_flow;
    }
    let daily = todayRow?.calculated_flow ?? null;
    if (daily === null && currRaw !== null && prevRaw !== null && currRaw >= prevRaw) {
      daily = currRaw - prevRaw;
    }

    let monthlySum = 0;
    let yearlySum = 0;
    let hasMonthly = false;
    let hasYearly = false;
    for (const item of allFlowList) {
      if (item.type !== meterType) continue;
      const v = item.calculated_flow ?? 0;
      if (item.date >= monthFirst && item.date <= targetDate) {
        monthlySum += v;
        hasMonthly = true;
      }
      if (item.date >= ytdStart && item.date <= targetDate) {
        yearlySum += v;
        hasYearly = true;
      }
    }

    return {
      prevRaw,
      currRaw,
      daily,
      monthly: hasMonthly ? monthlySum : null,
      yearly: hasYearly ? yearlySum : null,
      text: [
        fmtNum(prevRaw),
        fmtNum(currRaw),
        fmtNum(daily),
        hasMonthly ? fmtNum(monthlySum) : '-',
        hasYearly ? fmtNum(yearlySum) : '-',
      ],
    };
  };

  const buildSludgeRow = (targetDate) => {
    const daily = sludgeByDate.get(targetDate) || 0;
    let monthly = 0;
    let yearly = 0;
    for (const [d, amt] of sludgeByDate.entries()) {
      if (d >= monthFirst && d <= targetDate) monthly += amt;
      if (d >= ytdStart && d <= targetDate) yearly += amt;
    }
    return {
      daily,
      monthly,
      yearly,
      text: [
        '',
        '-',
        daily > 0 ? fmtNum(daily) : '-',
        monthly > 0 ? fmtNum(monthly) : '',
        yearly > 0 ? fmtNum(yearly) : '',
      ],
    };
  };

  const buildSupplyRow = (list, matcher, targetDate) => {
    const matched = list.filter((item) => matcher(item.name));
    const todayItems = matched.filter((item) => item.date === targetDate);
    const todayPurchase = todayItems.reduce((acc, x) => acc + (x.purchase || 0), 0);
    const todayUsage = todayItems.reduce((acc, x) => acc + (x.usage || 0), 0);

    let monthUsage = 0;
    let yearUsage = 0;
    let latestInv = null;
    for (const item of matched) {
      if (item.date >= monthFirst && item.date <= targetDate) {
        monthUsage += item.usage || 0;
      }
      if (item.date >= ytdStart && item.date <= targetDate) {
        yearUsage += item.usage || 0;
      }
      if (item.date <= targetDate && item.inventory !== null) {
        latestInv = item.inventory;
      }
    }

    return [
      todayPurchase > 0 ? fmtNum(todayPurchase) : '-',
      todayUsage > 0 ? fmtNum(todayUsage) : '-',
      monthUsage > 0 ? fmtNum(monthUsage) : '-',
      yearUsage > 0 ? fmtNum(yearUsage) : '-',
      latestInv !== null ? fmtNum(latestInv) : '-',
    ];
  };

  const buildDailySummary = (targetDate) => ({
    date: targetDate,
    dateLabel: formatDailyLogDateLabel(targetDate),
    author: authorsByDate.get(targetDate) || fallbackAuthor,
    notes: '',
    inflow: buildFlowRow(cfg.flowMap.inflow, targetDate),
    outflow: buildFlowRow(cfg.flowMap.outflow, targetDate),
    internalReturn: buildFlowRow(cfg.flowMap.internalReturn, targetDate),
    externalReturn: buildFlowRow(cfg.flowMap.externalReturn, targetDate),
    excessSludge: { text: ['-', '-', '-', '-', '-'] },
    sludgeExport: buildSludgeRow(targetDate),
    medicines: {
      glucose: buildSupplyRow(allMedList, (n) => n.includes('포도당'), targetDate),
      bicarbonate: buildSupplyRow(allMedList, (n) => n.includes('중탄산'), targetDate),
      pac: buildSupplyRow(allMedList, (n) => n.toUpperCase().includes('PAC') || n.includes('팩'), targetDate),
    },
    kits: {
      nh3: buildSupplyRow(allKitList, (n) => n.includes('NH3') || n.includes('암모니아'), targetDate),
      no3: buildSupplyRow(allKitList, (n) => n.includes('NO3') || n.includes('질산'), targetDate),
      po4: buildSupplyRow(allKitList, (n) => n.includes('PO4') || n.includes('인산'), targetDate),
      alk: buildSupplyRow(allKitList, (n) => n.toUpperCase().includes('ALK') || n.includes('알칼리'), targetDate),
    },
  });

  const firstSummary = buildDailySummary(monthFirst);
  const lastSummary = buildDailySummary(monthLast);

  const firstDayPrevRaw = firstSummary.inflow.prevRaw;
  const lastDayCurrRaw = lastSummary.inflow.currRaw;
  let monthlyInflowTotal = null;
  if (lastDayCurrRaw !== null && firstDayPrevRaw !== null && lastDayCurrRaw >= firstDayPrevRaw) {
    monthlyInflowTotal = lastDayCurrRaw - firstDayPrevRaw;
  } else {
    monthlyInflowTotal = lastSummary.inflow.monthly;
  }
  const monthlyInflowAvg =
    monthlyInflowTotal !== null ? (monthlyInflowTotal / daysInMonth).toFixed(1) : '-';

  // 양식 2(월 운영일지 1일~말일 일별 표 + 합계)용 일별 데이터 취합
  const sumMedUsageForDate = (targetDate, matcher) => {
    let total = 0;
    let found = false;
    for (const item of allMedList) {
      if (item.date === targetDate && matcher(item.name)) {
        total += item.usage || 0;
        found = true;
      }
    }
    return found ? total : null;
  };

  const dailyTableRows = [];
  const monthlyTotals = { inflow: 0, outflow: 0, sludge: 0, glucose: 0, bicarbonate: 0, pac: 0 };
  for (let d = 1; d <= daysInMonth; d++) {
    const ymd = formatDateYmd(numYear, numMonth, d);
    const inflow = flowByDateType.get(`${ymd}|유입유량계`)?.calculated_flow ?? null;
    const outflow = flowByDateType.get(`${ymd}|방류유량계`)?.calculated_flow ?? null;
    const sludge = sludgeByDate.get(ymd) || 0;
    const glucose = sumMedUsageForDate(ymd, (n) => n.includes('포도당'));
    const bicarbonate = sumMedUsageForDate(ymd, (n) => n.includes('중탄산'));
    const pac = sumMedUsageForDate(ymd, (n) => n.toUpperCase().includes('PAC') || n.includes('팩'));

    if (inflow && inflow > 0) monthlyTotals.inflow += inflow;
    if (outflow && outflow > 0) monthlyTotals.outflow += outflow;
    if (sludge && sludge > 0) monthlyTotals.sludge += sludge;
    if (glucose && glucose > 0) monthlyTotals.glucose += glucose;
    if (bicarbonate && bicarbonate > 0) monthlyTotals.bicarbonate += bicarbonate;
    if (pac && pac > 0) monthlyTotals.pac += pac;

    dailyTableRows.push({ day: d, date: ymd, inflow, outflow, sludge, glucose, bicarbonate, pac });
  }

  return {
    year: numYear,
    month: numMonth,
    mm,
    ddLast,
    daysInMonth,
    monthFirst,
    monthLast,
    firstDayPrevRaw,
    lastDayCurrRaw,
    monthlyInflowTotal,
    monthlyInflowAvg,
    firstSummary,
    lastSummary,
    dailyTableRows,
    monthlyTotals,
    hasData: flowRows.length > 0,
  };
}

/**
 * Balanced <hp:tbl>...</hp:tbl> 블록 범위 탐색 (중첩 안전)
 */
function findTopLevelTables(xml) {
  const tables = [];
  const openTag = '<hp:tbl';
  const closeTag = '</hp:tbl>';
  let pos = 0;

  while (pos < xml.length) {
    const start = xml.indexOf(openTag, pos);
    if (start === -1) break;
    let depth = 1;
    let scan = start + openTag.length;
    while (depth > 0 && scan < xml.length) {
      const nextOpen = xml.indexOf(openTag, scan);
      const nextClose = xml.indexOf(closeTag, scan);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose) {
        depth += 1;
        scan = nextOpen + openTag.length;
      } else {
        depth -= 1;
        scan = nextClose + closeTag.length;
      }
    }
    tables.push({ start, end: scan, xml: xml.slice(start, scan) });
    pos = scan;
  }
  return tables;
}

/**
 * 테이블 XML 내 특정 (colAddr, rowAddr) 셀의 텍스트를 교체하고 linesegarray 제거
 */
function setTableCellText(tblXml, colAddr, rowAddr, text) {
  const addrToken = `<hp:cellAddr colAddr="${colAddr}" rowAddr="${rowAddr}"`;
  const addrIdx = tblXml.indexOf(addrToken);
  if (addrIdx === -1) return tblXml;

  const tcStart = tblXml.lastIndexOf('<hp:tc', addrIdx);
  const tcEndToken = '</hp:tc>';
  const tcEndIdx = tblXml.indexOf(tcEndToken, addrIdx);
  if (tcStart === -1 || tcEndIdx === -1) return tblXml;

  const tcBlock = tblXml.slice(tcStart, tcEndIdx + tcEndToken.length);
  const pMatch = tcBlock.match(/<hp:p\b([^>]*)>([\s\S]*?)<\/hp:p>/);
  if (!pMatch) return tblXml;

  const pFull = pMatch[0];
  const pAttrs = pMatch[1];
  const pInner = pMatch[2];

  // 첫 번째 <hp:run ...> 속성 및 내부 <hp:ctrl><hp:bookmark .../></hp:ctrl> 보존
  const runMatch = pInner.match(/<hp:run\b([^>]*?)(?:\s*\/>|>([\s\S]*?)<\/hp:run>)/);
  const runAttrs = runMatch ? runMatch[1] : ' charPrIDRef="30"';
  const runBody = runMatch && runMatch[2] ? runMatch[2] : '';
  const bmMatch = runBody.match(/<hp:ctrl>\s*<hp:bookmark\b[^>]*\/>\s*<\/hp:ctrl>/);
  const bmXml = bmMatch ? bmMatch[0] : '';

  const textStr = String(text ?? '');
  let newRun;
  if (!textStr && !bmXml) {
    newRun = `<hp:run${runAttrs} />`;
  } else if (!textStr && bmXml) {
    newRun = `<hp:run${runAttrs}>${bmXml}<hp:t /></hp:run>`;
  } else {
    newRun = `<hp:run${runAttrs}>${bmXml}<hp:t>${escapeXml(textStr)}</hp:t></hp:run>`;
  }

  // stale linesegarray 제거 → 한컴이 새 텍스트 길이에 맞게 자동 계산
  const newP = `<hp:p${pAttrs}>${newRun}</hp:p>`;
  const newTcBlock = tcBlock.replace(pFull, newP);
  return tblXml.slice(0, tcStart) + newTcBlock + tblXml.slice(tcEndIdx + tcEndToken.length);
}

/**
 * 북마크가 포함된 <hp:p> 블록을 찾아 텍스트를 안전하게 치환 (linesegarray 제거)
 */
function replaceBookmarkRunText(xml, bookmarkName, newText) {
  const escapedBm = bookmarkName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pRegex = new RegExp(
    `(<hp:p\\b[^>]*>[\\s\\S]*?<hp:ctrl>\\s*<hp:bookmark\\s+name="${escapedBm}"\\s*/>\\s*</hp:ctrl>)(?:<hp:t[^>]*>[\\s\\S]*?</hp:t>|<hp:t\\s*/>)?(</hp:run>[\\s\\S]*?</hp:p>)`
  );
  let matched = xml.replace(pRegex, (_m, head, tail) => {
    const cleanTail = tail.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
    return `${head}<hp:t>${escapeXml(newText)}</hp:t>${cleanTail}`;
  });
  return matched;
}

/**
 * 1페이지 본문 '제목' 북마크 <hp:p> 치환 (제목 북마크는 </hp:run> 다음 <hp:run charPrIDRef="5"><hp:t>...</hp:t></hp:run>에 있음)
 */
function replaceTitleBookmarkParagraph(xml, newTitle) {
  const pRegex = /(<hp:p\b[^>]*>[\s\S]*?<hp:bookmark\s+name="제목"\s*\/>[\s\S]*?<\/hp:run>\s*<hp:run\b[^>]*>)<hp:t>[\s\S]*?<\/hp:t>(<\/hp:run>[\s\S]*?<\/hp:p>)/;
  return xml.replace(pRegex, (_m, head, tail) => {
    const cleanTail = tail.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
    return `${head}<hp:t>${escapeXml(newTitle)}</hp:t>${cleanTail}`;
  });
}

/**
 * 2·3페이지 일일운영일지 표(Table 3 / Table 4) 데이터 일괄 바인딩
 */
function populateDailyLogTable(tblXml, cfg, summary, customNotes = '') {
  let out = tblXml;

  // R0: 제목, R1: 일시 / 기술자 / 특이사항
  out = setTableCellText(out, 0, 0, `횡성(${cfg.dirLabel})휴게소  오수처리시설 일일운영일지`);
  out = setTableCellText(out, 1, 1, summary.dateLabel);
  out = setTableCellText(out, 7, 1, summary.author);
  out = setTableCellText(out, 13, 1, customNotes || summary.notes || '');

  // 1. 일일처리 현황 (cols: 2=전일지침, 4=금일지침, 8=처리량, 11=월간누계, 15=연간누계)
  const flowCols = [2, 4, 8, 11, 15];
  const flowRows = [
    { row: 4, vals: summary.inflow.text },
    { row: 5, vals: summary.outflow.text },
    { row: 6, vals: summary.internalReturn.text },
    { row: 7, vals: summary.externalReturn.text },
    { row: 8, vals: summary.excessSludge.text },
    { row: 9, vals: summary.sludgeExport.text },
  ];
  for (const fr of flowRows) {
    for (let i = 0; i < flowCols.length; i++) {
      out = setTableCellText(out, flowCols[i], fr.row, fr.vals[i]);
    }
  }

  // 2. 약품사용 현황 & 분석시약 (cols: 5=구입량, 9=사용량, 12=월간누계, 14=연간누계, 16=잔량)
  const supplyCols = [5, 9, 12, 14, 16];
  const supplyRows = [
    { row: 12, vals: summary.medicines.glucose },
    { row: 13, vals: summary.medicines.bicarbonate },
    { row: 14, vals: summary.medicines.pac },
    { row: 17, vals: summary.kits.nh3 },
    { row: 18, vals: summary.kits.no3 },
    { row: 19, vals: summary.kits.po4 },
    { row: 20, vals: summary.kits.alk },
  ];
  for (const sr of supplyRows) {
    for (let i = 0; i < supplyCols.length; i++) {
      out = setTableCellText(out, supplyCols[i], sr.row, sr.vals[i]);
    }
  }

  return out;
}

async function getHoengseongStatus(year, month, direction = 'gangneung') {
  const cfg = getSiteCfg(direction);
  const data = await fetchHoengseongData(cfg, year, month);
  const tplPath = resolveTemplateFilePath(TEMPLATE_FILE_NAME);
  return {
    siteId: cfg.id,
    siteName: cfg.name,
    shortName: cfg.shortName,
    year: data.year,
    month: data.month,
    targetYm: `${data.year}${data.mm}`,
    templateExists: !!tplPath,
    hasData: data.hasData,
    monthlyInflowTotal: data.monthlyInflowTotal,
    monthlyInflowAvg: data.monthlyInflowAvg,
    firstDay: data.firstSummary.dateLabel,
    lastDay: data.lastSummary.dateLabel,
  };
}

/**
 * 횡성휴게소(강릉/인천) 양식 1: 유입량 공문 + 1일·말일 운영일지 HWPX 생성
 */
async function generateHoengseongInflowReport(year, month, direction = 'gangneung', customInputs = {}) {
  const cfg = getSiteCfg(direction);
  const numYear = parseInt(year, 10);
  const numMonth = parseInt(month, 10);
  const yy = String(numYear).slice(-2);
  const targetYm = `${numYear}${String(numMonth).padStart(2, '0')}`;

  await ensureTemplateFileAsync(TEMPLATE_FILE_NAME).catch(() => null);
  const tplPath = resolveTemplateFilePath(TEMPLATE_FILE_NAME);
  if (!tplPath || !fs.existsSync(tplPath)) {
    throw new Error(`횡성 유입량 공문 템플릿(${TEMPLATE_FILE_NAME})을 찾을 수 없습니다.`);
  }

  const data = await fetchHoengseongData(cfg, numYear, numMonth);
  const docNumber = `${numYear}-${data.mm}${data.ddLast} `;
  const issueDate = `${numYear}. ${data.mm}. ${data.ddLast}`;
  const docTitle = `${numYear}년 ${numMonth}월 횡성(${cfg.dirLabel}) 휴게소 개인하수처리시설 유입량의 건`;

  const zip = await JSZip.loadAsync(fs.readFileSync(tplPath));
  const secFile = zip.file('Contents/section0.xml');
  if (!secFile) {
    throw new Error('HWPX 템플릿 내부에 Contents/section0.xml이 없습니다.');
  }

  let secXml = await secFile.async('string');
  const tables = findTopLevelTables(secXml);
  if (tables.length < 4) {
    throw new Error(`예상된 표 4개를 찾지 못했습니다 (발견: ${tables.length}개).`);
  }

  // Table 1 (index 0): 문서번호 / 시행일자 / 수신 / 참조
  let tbl1 = tables[0].xml;
  tbl1 = replaceBookmarkRunText(tbl1, '문서번호', docNumber);
  tbl1 = replaceBookmarkRunText(tbl1, '시행일자', issueDate);
  tbl1 = replaceBookmarkRunText(tbl1, '수신', cfg.recipient);
  tbl1 = replaceBookmarkRunText(tbl1, '참조', cfg.referenceDir);

  // Table 2 (index 1): <M월 유입량 상세내역> (셀 병합 유지 X, 1일 행 월합·월평균 공란, 말일 행에만 기재)
  let tbl2 = tables[1].xml;
  tbl2 = setTableCellText(tbl2, 0, 1, `${data.mm}월 01일`);
  tbl2 = setTableCellText(tbl2, 1, 1, fmtNum(data.firstDayPrevRaw));
  tbl2 = setTableCellText(tbl2, 2, 1, '');
  tbl2 = setTableCellText(tbl2, 3, 1, '');
  tbl2 = setTableCellText(tbl2, 0, 2, `${data.mm}월 ${data.ddLast}일`);
  tbl2 = setTableCellText(tbl2, 1, 2, fmtNum(data.lastDayCurrRaw));
  tbl2 = setTableCellText(tbl2, 2, 2, fmtNum(data.monthlyInflowTotal));
  tbl2 = setTableCellText(tbl2, 3, 2, data.monthlyInflowAvg);

  // Table 3 (index 2): Page 2 — 당월 1일 일일운영일지
  const tbl3 = populateDailyLogTable(tables[2].xml, cfg, data.firstSummary, customInputs.firstNotes || '');

  // Table 4 (index 3): Page 3 — 당월 말일 일일운영일지 (북마크 없이 XML 좌표 직접 주입)
  const tbl4 = populateDailyLogTable(tables[3].xml, cfg, data.lastSummary, customInputs.lastNotes || '');

  // 뒤에서부터 교체해 오프셋 어긋남 방지
  const replacements = [tbl1, tbl2, tbl3, tbl4];
  for (let i = 3; i >= 0; i--) {
    secXml = secXml.slice(0, tables[i].start) + replacements[i] + secXml.slice(tables[i].end);
  }

  // Page 1 본문 북마크 (표 외부 문단)
  secXml = replaceTitleBookmarkParagraph(secXml, docTitle);
  secXml = replaceBookmarkRunText(secXml, '월유량상세', `${numMonth}월 유입량 상세내역서를 제출합니다.`);
  secXml = replaceBookmarkRunText(secXml, '월유입량표제목', `${numMonth}월 유입량 상세내역>`);

  zip.file('Contents/section0.xml', secXml);

  if (zip.file('Preview/PrvText.txt')) {
    const prv = [
      '더죤환경기술주식회사',
      `문서번호 ${docNumber.trim()}`,
      `시행일자 ${issueDate}`,
      `수신 : ${cfg.recipient}`,
      `참조 : ${cfg.reference}`,
      `제목 : ${docTitle}`,
      `<${numMonth}월 유입량 상세내역>`,
      `1일(${data.mm}.01) ${fmtNum(data.firstDayPrevRaw)} / 말일(${data.mm}.${data.ddLast}) ${fmtNum(data.lastDayCurrRaw)} / 월유입량합 ${fmtNum(data.monthlyInflowTotal)} / 월평균 ${data.monthlyInflowAvg}`,
    ].join('\r\n');
    zip.file('Preview/PrvText.txt', prv);
  }

  const outputBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const desktop = getPrimaryDesktop();
  const outDir = path.join(desktop, '월정산', '횡성마감자료', targetYm);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const outputFileName = `${yy}.${numMonth}월 유입량공문 횡성(${cfg.dirLabel}).hwpx`;
  const outPath = path.join(outDir, outputFileName);
  fs.writeFileSync(outPath, outputBuffer);

  console.log(`[hoengseongSettlement] [${cfg.shortName}] 유입량 공문 생성 완료 -> ${outPath}`);

  return {
    success: true,
    siteId: cfg.id,
    siteName: cfg.name,
    shortName: cfg.shortName,
    targetYm,
    fileName: outputFileName,
    outPath,
    savedPaths: [outPath],
    summary: {
      docNumber: docNumber.trim(),
      issueDate,
      firstDayPrevRaw: data.firstDayPrevRaw,
      lastDayCurrRaw: data.lastDayCurrRaw,
      monthlyInflowTotal: data.monthlyInflowTotal,
      monthlyInflowAvg: data.monthlyInflowAvg,
      firstDateLabel: data.firstSummary.dateLabel,
      lastDateLabel: data.lastSummary.dateLabel,
    },
  };
}

function fmtCellVal(v) {
  if (v === null || v === undefined || v <= 0) return '';
  return Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : String(Number(v.toFixed(1)));
}

/**
 * 횡성 방향/월 기준 계산서 이미지 탐색 (키트: 케이엠, 약품: 영일)
 */
function findHoengseongInvoiceFile(searchDirs, dirLabel, vendorRegex) {
  const oppositeDir = dirLabel === '강릉' ? '인천' : '강릉';
  const validExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
  for (const dir of searchDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      const files = fs.readdirSync(dir).sort();
      for (const f of files) {
        const ext = path.extname(f).toLowerCase();
        if (!validExts.has(ext)) continue;
        if (!f.includes('횡성') || !f.includes(dirLabel) || f.includes(oppositeDir)) continue;
        if (/입금표|입금증|매출계산서|mlss|성적서/i.test(f)) continue;
        if (vendorRegex.test(f)) {
          return path.join(dir, f);
        }
      }
    } catch (_) {}
  }
  return null;
}

async function normalizeImageToJpegBuffer(inputBuf, maxWidth = 1400, quality = 90) {
  if (!inputBuf) return null;
  try {
    return await sharp(inputBuf)
      .rotate()
      .resize({ width: maxWidth, withoutEnlargement: true })
      .jpeg({ quality })
      .toBuffer();
  } catch (err) {
    console.warn('[hoengseongSettlement] sharp 이미지 변환 실패, 원본 사용:', err.message);
    return inputBuf;
  }
}

/**
 * 횡성휴게소(강릉/인천) 양식 2: 키트·약품·월운영일지 HWPX 생성
 */
async function generateHoengseongKitMedReport(year, month, direction = 'gangneung', _customInputs = {}) {
  const cfg = getSiteCfg(direction);
  const numYear = parseInt(year, 10);
  const numMonth = parseInt(month, 10);
  const yy = String(numYear).slice(-2);
  const targetYm = `${numYear}${String(numMonth).padStart(2, '0')}`;

  await ensureTemplateFileAsync(KIT_MED_TEMPLATE_FILE_NAME).catch(() => null);
  const tplPath = resolveTemplateFilePath(KIT_MED_TEMPLATE_FILE_NAME);
  if (!tplPath || !fs.existsSync(tplPath)) {
    throw new Error(`횡성 키트·약품·일지 템플릿(${KIT_MED_TEMPLATE_FILE_NAME})을 찾을 수 없습니다.`);
  }

  const desktop = getPrimaryDesktop();
  const outDir = path.join(desktop, '월정산', '횡성마감자료', targetYm);

  // 1. Google Drive 증빙 동기화 및 BigQuery 월 데이터 조회 병행
  const [, data, photoSummary, vendorKw] = await Promise.all([
    ensureSettlementEvidence({ siteName: cfg.name, year: numYear, month: numMonth }).catch(() => null),
    fetchHoengseongData(cfg, numYear, numMonth),
    getMonthlyPhotoSummary({ siteName: cfg.name, year: numYear, month: numMonth }).catch(() => null),
    getSiteVendorKeywords({ siteId: cfg.siteId, siteName: cfg.name }),
  ]);

  // 2. 계산서(구글 시트 현장별 거래처 매핑 동적 연동) 탐색
  const invoiceDirs = [
    getEvidenceCacheDir('계산서', targetYm),
    outDir,
    path.join(outDir, '계산서'),
  ];
  const kitInvoicePath = findHoengseongInvoiceFile(invoiceDirs, cfg.dirLabel, buildVendorRegex(vendorKw.kit));
  const medInvoicePath = findHoengseongInvoiceFile(invoiceDirs, cfg.dirLabel, buildVendorRegex(vendorKw.medicine));

  // 3. 약품입고 사진 2장 탐색 (없으면 해당 셀 비움, 키트사진은 템플릿 원본 그대로 유지)
  const medPhotos = [];
  const driveMedFiles = photoSummary?.medicineInPhotos?.files || [];
  for (const item of driveMedFiles.slice(0, 2)) {
    try {
      let rawBuf = null;
      const localSrc = item.localPath || item.path;
      const driveId = item.driveFileId || item.id;
      if (localSrc && fs.existsSync(localSrc)) {
        rawBuf = fs.readFileSync(localSrc);
      } else if (driveId) {
        rawBuf = await downloadDriveFileBuffer(driveId);
      }
      if (rawBuf) {
        medPhotos.push(await normalizeImageToJpegBuffer(rawBuf, 1200, 88));
      }
    } catch (e) {
      console.warn(`[hoengseongSettlement] 약품입고 사진 로드 실패 (${item.name}):`, e.message);
    }
  }
  if (medPhotos.length < 2) {
    const localMedDir = path.join(outDir, '4_약품입고');
    if (fs.existsSync(localMedDir)) {
      const files = fs.readdirSync(localMedDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
      for (const f of files) {
        if (medPhotos.length >= 2) break;
        const buf = await normalizeImageToJpegBuffer(fs.readFileSync(path.join(localMedDir, f)), 1200, 88);
        if (buf) medPhotos.push(buf);
      }
    }
  }

  const zip = await JSZip.loadAsync(fs.readFileSync(tplPath));
  const secFile = zip.file('Contents/section0.xml');
  if (!secFile) {
    throw new Error('HWPX 템플릿 내부에 Contents/section0.xml이 없습니다.');
  }

  let secXml = await secFile.async('string');
  const tables = findTopLevelTables(secXml);
  if (tables.length < 3) {
    throw new Error(`예상된 표 3개를 찾지 못했습니다 (발견: ${tables.length}개).`);
  }

  const replaceMonthLabel = (tblXml) =>
    tblXml.replace(
      /(<hp:p\b[^>]*>(?:(?!<\/hp:p>)[\s\S])*?<hp:t>)\(강릉11월\)(<\/hp:t>(?:(?!<\/hp:p>)[\s\S])*?)<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>((?:(?!<\/hp:p>)[\s\S])*?<\/hp:p>)/,
      `$1(${escapeXml(cfg.dirLabel)}${numMonth}월)$2$3`
    );

  // Table 1 (index 0): 수질분석비(방향+월) + 키트사진2장 유지 + 키트계산서(image3)
  let tbl1 = replaceMonthLabel(tables[0].xml);
  if (kitInvoicePath && fs.existsSync(kitInvoicePath)) {
    const kitInvBuf = await normalizeImageToJpegBuffer(fs.readFileSync(kitInvoicePath), 1600, 92);
    zip.file('BinData/image3.jpg', kitInvBuf);
    console.log(`[hoengseongSettlement] [${cfg.shortName}] 키트계산서 바인딩: ${path.basename(kitInvoicePath)}`);
  } else {
    tbl1 = setTableCellText(tbl1, 1, 1, '');
  }

  // Table 2 (index 1): 약품비(방향+월) + 약품입고1,2(없으면 비움) + 약품계산서(image6 + curSz 언더플로우 보정)
  let tbl2 = replaceMonthLabel(tables[1].xml);
  if (medPhotos[0]) {
    zip.file('BinData/image4.jpg', medPhotos[0]);
  } else {
    tbl2 = setTableCellText(tbl2, 1, 0, '');
  }
  if (medPhotos[1]) {
    zip.file('BinData/image5.jpg', medPhotos[1]);
  } else {
    tbl2 = setTableCellText(tbl2, 2, 0, '');
  }
  // 템플릿 image6 <hp:curSz height="4294946698"> uint32 언더플로우 보정 (실제 높이 20598)
  tbl2 = tbl2.replace(/(<hp:curSz\s+width="34005"\s+height=")\d{7,}(")/g, '$120598$2');
  if (medInvoicePath && fs.existsSync(medInvoicePath)) {
    const medInvBuf = await normalizeImageToJpegBuffer(fs.readFileSync(medInvoicePath), 1600, 92);
    zip.file('BinData/image6.jpg', medInvBuf);
    console.log(`[hoengseongSettlement] [${cfg.shortName}] 약품계산서 바인딩: ${path.basename(medInvoicePath)}`);
  } else {
    tbl2 = setTableCellText(tbl2, 1, 1, '');
  }

  // Table 3 (index 2): 월 운영일지 (1일~31일 R2~R32 + R33 합계)
  let tbl3 = tables[2].xml;
  for (let day = 1; day <= 31; day++) {
    const rowIdx = day + 1;
    if (day <= data.daysInMonth) {
      const rowData = data.dailyTableRows[day - 1];
      tbl3 = setTableCellText(tbl3, 0, rowIdx, String(day));
      tbl3 = setTableCellText(tbl3, 1, rowIdx, fmtCellVal(rowData.inflow));
      tbl3 = setTableCellText(tbl3, 2, rowIdx, fmtCellVal(rowData.outflow));
      tbl3 = setTableCellText(tbl3, 3, rowIdx, fmtCellVal(rowData.sludge));
      tbl3 = setTableCellText(tbl3, 4, rowIdx, fmtCellVal(rowData.glucose));
      tbl3 = setTableCellText(tbl3, 5, rowIdx, fmtCellVal(rowData.bicarbonate));
      tbl3 = setTableCellText(tbl3, 6, rowIdx, fmtCellVal(rowData.pac));
    } else {
      for (let colIdx = 0; colIdx <= 6; colIdx++) {
        tbl3 = setTableCellText(tbl3, colIdx, rowIdx, '');
      }
    }
  }
  tbl3 = setTableCellText(tbl3, 0, 33, '합계');
  tbl3 = setTableCellText(tbl3, 1, 33, fmtCellVal(data.monthlyTotals.inflow));
  tbl3 = setTableCellText(tbl3, 2, 33, fmtCellVal(data.monthlyTotals.outflow));
  tbl3 = setTableCellText(tbl3, 3, 33, fmtCellVal(data.monthlyTotals.sludge));
  tbl3 = setTableCellText(tbl3, 4, 33, fmtCellVal(data.monthlyTotals.glucose));
  tbl3 = setTableCellText(tbl3, 5, 33, fmtCellVal(data.monthlyTotals.bicarbonate));
  tbl3 = setTableCellText(tbl3, 6, 33, fmtCellVal(data.monthlyTotals.pac));

  const replacements = [tbl1, tbl2, tbl3];
  for (let i = 2; i >= 0; i--) {
    secXml = secXml.slice(0, tables[i].start) + replacements[i] + secXml.slice(tables[i].end);
  }

  secXml = replaceBookmarkRunText(secXml, '월운영일지', `${numMonth}월 오수처리시설 운영일지`);
  zip.file('Contents/section0.xml', secXml);

  if (zip.file('Preview/PrvText.txt')) {
    const prv = [
      `수질분석비(${cfg.dirLabel}${numMonth}월)`,
      `약품비(${cfg.dirLabel}${numMonth}월)`,
      `${numMonth}월 오수처리시설 운영일지`,
      `합계: 유입 ${fmtCellVal(data.monthlyTotals.inflow)} / 방류 ${fmtCellVal(data.monthlyTotals.outflow)} / 슬러지 ${fmtCellVal(data.monthlyTotals.sludge)} / 포도당 ${fmtCellVal(data.monthlyTotals.glucose)} / 중탄산 ${fmtCellVal(data.monthlyTotals.bicarbonate)} / PAC ${fmtCellVal(data.monthlyTotals.pac)}`,
    ].join('\r\n');
    zip.file('Preview/PrvText.txt', prv);
  }

  const outputBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const outputFileName = `키트,약품,일지.${yy}.${numMonth}월 횡성(${cfg.dirLabel}).hwpx`;
  const outPath = path.join(outDir, outputFileName);
  fs.writeFileSync(outPath, outputBuffer);

  console.log(`[hoengseongSettlement] [${cfg.shortName}] 키트·약품·일지 생성 완료 -> ${outPath}`);

  return {
    success: true,
    siteId: cfg.id,
    siteName: cfg.name,
    shortName: cfg.shortName,
    targetYm,
    fileName: outputFileName,
    outPath,
    savedPaths: [outPath],
    matchedInvoices: {
      kit: kitInvoicePath ? path.basename(kitInvoicePath) : null,
      medicine: medInvoicePath ? path.basename(medInvoicePath) : null,
    },
    medPhotoCount: medPhotos.length,
    monthlyTotals: data.monthlyTotals,
  };
}

async function generateHoengseongAllReports(year, month, direction = 'gangneung', customInputs = {}) {
  const [inflowResult, kitMedResult] = await Promise.all([
    generateHoengseongInflowReport(year, month, direction, customInputs),
    generateHoengseongKitMedReport(year, month, direction, customInputs),
  ]);
  const allSavedPaths = [...(inflowResult.savedPaths || []), ...(kitMedResult.savedPaths || [])];
  return {
    success: true,
    siteId: inflowResult.siteId,
    siteName: inflowResult.siteName,
    shortName: inflowResult.shortName,
    targetYm: inflowResult.targetYm,
    fileName: `${inflowResult.fileName}, ${kitMedResult.fileName}`,
    outPath: inflowResult.outPath,
    savedPaths: allSavedPaths,
    allSavedPaths,
    inflowResult,
    kitMedResult,
  };
}

module.exports = {
  getHoengseongStatus,
  generateHoengseongInflowReport,
  generateHoengseongKitMedReport,
  generateHoengseongAllReports,
};
