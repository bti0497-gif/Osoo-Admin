'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { getDesktopDirectories, getEvidenceCacheDir } = require('./settlementEvidenceSyncService.cjs');
const {
  ensureTemplateFromDrive,
} = require('./settlementTemplateDriveService.cjs');
const {
  getSiteVendorKeywords,
  getCachedSiteVendorKeywords,
} = require('./settlementVendorResolver.cjs');

const STATEMENT_TEMPLATES = {
  waterQuality: {
    templateFileName: 'statement_cheongju_daesin.xlsx',
    localFileNames: ['대신환경 명세서.xlsx', 'statement_cheongju_daesin.xlsx'],
    exportSheet: '청주휴게소',
    exportRange: 'B2:K14',
    label: '대신',
  },
  kit: {
    templateFileName: 'statement_cheongju_km.xlsx',
    localFileNames: ['케이엠 거래명세서(작업중).xlsx', '케이엠 거래명세서.xlsx', 'statement_cheongju_km.xlsx'],
    exportSheet: 'Sheet1',
    exportRange: 'B2:I23',
    label: '케이엠',
  },
  chemical: {
    templateFileName: 'statement_cheongju_hd.xlsx',
    localFileNames: ['에이치디이앤씨 거래명세표.xlsx', 'statement_cheongju_hd.xlsx'],
    exportSheet: '청주',
    exportRange: 'A1:H20',
    label: '에이치디이앤씨',
  },
};

const INVOICE_KEYWORDS_BY_TYPE = {
  waterQuality: ['대신', '대신환경', '대신환경기술', '지오이엔씨', '이오이앤씨', '지오', '이오'],
  kit: ['케이엠', '케이엠에스씨', '케이엠에스', 'km'],
  chemical: ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일'],
};

const DEFAULT_CHEMICAL_ITEMS = [
  { name: '포도당 40%', unit: 'kg', qty: 1000, price: 860 },
  { name: 'PAC 17%', unit: 'kg', qty: 800, price: 760 },
  { name: '중탄산소다 98%', unit: 'kg', qty: 700, price: 820 },
  { name: '응집제', unit: 'kg', qty: 10, price: 5500 },
  { name: '알루민산소다 25%', unit: 'kg', qty: 700, price: 600 },
];

// 클립보드 경합 방지를 위한 Excel COM 직렬화 큐
let excelExportQueue = Promise.resolve();

// 동일 계산서 파일 중복 판독 방지 메모리 캐시 (key: `${type}|${fullPath}|${mtimeMs}`)
const invoiceExtractCache = new Map();
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_CANDIDATE_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];

function normalizeIsoDate(rawDate, fallbackYm) {
  const str = String(rawDate || '').trim();
  const m = str.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (m) {
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  }
  const compact = str.replace(/[^0-9]/g, '');
  if (/^\d{8}$/.test(compact)) {
    return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  }
  if (/^\d{6}$/.test(String(fallbackYm || ''))) {
    const y = Number(fallbackYm.slice(0, 4));
    const mo = Number(fallbackYm.slice(4, 6));
    const lastDay = new Date(y, mo, 0).getDate();
    return `${y}-${String(mo).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function parseNumericAmount(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const cleaned = String(value).replace(/[^0-9.-]/g, '');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 명세서 엑셀 템플릿 파일 탐색
 * 우선순위:
 * 1) AppData/templates/settlement (Drive 동기화 또는 사용자 교체 양식)
 * 2) 바탕화면 월정산/_과거_점검준비_백업/명세서 또는 월정산/명세서
 * 3) Electron extraResources (process.resourcesPath/templates/statements)
 * 4) 프로젝트 내장 templates/statements
 */
async function resolveStatementTemplatePath(type) {
  const meta = STATEMENT_TEMPLATES[type];
  if (!meta) {
    throw new Error(`지원하지 않는 명세서 타입입니다: ${type}`);
  }

  // Drive 정산양식 동기화 시도 (실패해도 로컬/내장 폴백 사용)
  let driveSyncedPath = null;
  try {
    driveSyncedPath = await ensureTemplateFromDrive(meta.templateFileName, meta.localFileNames);
  } catch (_) {}

  const candidates = [];

  // 1) AppData 동기화/교체 양식
  if (driveSyncedPath) candidates.push(driveSyncedPath);
  const appDataRoot = process.env.APP_DATA_PATH ||
    (process.env.APPDATA ? path.join(process.env.APPDATA, 'Osoo_Admin_App') : '');
  if (appDataRoot) {
    candidates.push(path.join(appDataRoot, 'templates', 'settlement', meta.templateFileName));
  }

  // 2) 사용자 바탕화면 명세서 폴더
  const desktopDirs = getDesktopDirectories();
  for (const desktop of desktopDirs) {
    for (const localName of meta.localFileNames) {
      candidates.push(path.join(desktop, '월정산', '명세서', localName));
      candidates.push(path.join(desktop, '월정산', '_과거_점검준비_백업', '명세서', localName));
      candidates.push(path.join(desktop, '정산양식', localName));
    }
  }

  // 3) Electron extraResources
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'templates', 'statements', meta.templateFileName));
  }

  // 4) 프로젝트 내장 경로
  candidates.push(path.join(__dirname, '..', '..', 'templates', 'statements', meta.templateFileName));
  candidates.push(path.join(process.cwd(), 'templates', 'statements', meta.templateFileName));

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`명세서 엑셀 템플릿을 찾을 수 없습니다 (${meta.templateFileName}).`);
}

function getCheongjuInvoiceCandidateDirs(targetYm) {
  const dirs = [];
  const desktopDirs = getDesktopDirectories();
  for (const desktop of desktopDirs) {
    dirs.push(path.join(desktop, '월정산', '청주마감자료', targetYm, '계산서'));
    dirs.push(path.join(desktop, '월정산', '계산서', targetYm));
  }
  dirs.push(getEvidenceCacheDir('계산서', targetYm));
  return [...new Set(dirs.filter(Boolean))];
}

function findCheongjuInvoiceFile(targetYm, type, extraKeywords = null) {
  const baseKeywords = INVOICE_KEYWORDS_BY_TYPE[type];
  if (!targetYm || !baseKeywords) return null;

  const typeToResolverKey = { waterQuality: 'water', kit: 'kit', chemical: 'medicine' };
  const resolverKey = typeToResolverKey[type];
  const cachedKw = resolverKey ? (getCachedSiteVendorKeywords({ siteName: '청주휴게소(서울방향)' })[resolverKey] || []) : [];
  const keywords = Array.from(new Set([
    ...(Array.isArray(extraKeywords) ? extraKeywords : []),
    ...cachedKw,
    ...baseKeywords,
  ]));

  const dirs = getCheongjuInvoiceCandidateDirs(targetYm);
  const candidates = [];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch (_) {
      continue;
    }

    for (const file of files) {
      if (!/\.(jpg|jpeg|png|webp)$/i.test(file)) continue;
      if (file.includes('매출계산서')) continue;
      const lower = file.toLowerCase();
      if (!lower.includes('청주')) continue;

      const matched = keywords.some((kw) => lower.includes(String(kw).toLowerCase()));
      if (!matched) continue;

      const fullPath = path.join(dir, file);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(fullPath).mtimeMs;
      } catch (_) {}

      const exactYmScore = file.includes(`_${targetYm}_`) ? 1 : 0;
      candidates.push({ fullPath, fileName: file, exactYmScore, mtimeMs });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.exactYmScore - a.exactYmScore) || (b.mtimeMs - a.mtimeMs));
  return candidates[0];
}

function resolveExportScriptPath() {
  const candidates = [
    path.join(__dirname, 'cheongjuStatementExport.ps1'),
    process.resourcesPath
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'server', 'services', 'cheongjuStatementExport.ps1')
      : null,
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return path.join(__dirname, 'cheongjuStatementExport.ps1');
}

function getSafeTempDir() {
  const candidates = [];
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Temp'));
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'Osoo_Admin_App', 'temp'));
  candidates.push(os.tmpdir());
  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch (_) {}
  }
  return os.tmpdir();
}

function runExcelExportScript(configObj) {
  const task = () => new Promise((resolve, reject) => {
    const safeTmp = getSafeTempDir();
    const tmpDir = fs.mkdtempSync(path.join(safeTmp, 'osoo_cj_stmt_'));
    const workFile = path.join(tmpDir, 'work.xlsx');
    const configPath = path.join(tmpDir, 'config.json');
    const outPng = path.join(tmpDir, 'statement.png');

    const cleanup = () => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    };

    try {
      fs.copyFileSync(configObj.templatePath, workFile);
      const payload = {
        workFile,
        outPng,
        exportSheet: configObj.exportSheet,
        exportRange: configObj.exportRange,
        writes: configObj.writes,
      };
      fs.writeFileSync(configPath, JSON.stringify(payload, null, 2), 'utf8');

      const psScript = resolveExportScriptPath();
      execFile(
        'powershell.exe',
        ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-ConfigPath', configPath],
        { timeout: 60000, windowsHide: true, env: { ...process.env, TEMP: safeTmp, TMP: safeTmp } },
        (err, stdout, stderr) => {
          if (err) {
            const detail = String(stderr || stdout || err.message || '').trim();
            cleanup();
            return reject(new Error(`엑셀 명세서 이미지 생성 실패: ${detail.slice(0, 300)}`));
          }
          if (!fs.existsSync(outPng)) {
            cleanup();
            return reject(new Error('엑셀 명세서 PNG 파일이 생성되지 않았습니다.'));
          }
          try {
            const buffer = fs.readFileSync(outPng);
            cleanup();
            return resolve(buffer);
          } catch (readErr) {
            cleanup();
            return reject(readErr);
          }
        }
      );
    } catch (setupErr) {
      cleanup();
      reject(setupErr);
    }
  });

  const next = excelExportQueue.then(task, task);
  excelExportQueue = next.catch(() => {});
  return next;
}

/**
 * 청주 거래명세서 엑셀 자동 입력 후 PNG 버퍼 생성
 */
async function generateCheongjuStatementPng({
  type,
  targetYm,
  date,
  amount,
  bodAmount,
  mlssAmount,
  chemicalItems,
}) {
  const meta = STATEMENT_TEMPLATES[type];
  if (!meta) {
    throw new Error(`유효하지 않은 명세서 타입입니다: ${type}`);
  }

  const templatePath = await resolveStatementTemplatePath(type);
  const isoDate = normalizeIsoDate(date, targetYm);
  const writes = [];

  if (type === 'waterQuality') {
    const bodVal = bodAmount !== undefined && bodAmount !== null && bodAmount !== ''
      ? parseNumericAmount(bodAmount, 0)
      : 0;
    const mlssVal = mlssAmount !== undefined && mlssAmount !== null && mlssAmount !== ''
      ? parseNumericAmount(mlssAmount, 0)
      : parseNumericAmount(amount, 0);

    writes.push({ sheet: '명세목록', cell: 'A3', kind: 'date', value: isoDate });
    writes.push({ sheet: '명세목록', cell: 'E3', kind: 'number', value: bodVal });
    writes.push({ sheet: '명세목록', cell: 'H3', kind: 'number', value: mlssVal });
  } else if (type === 'kit') {
    const supplyAmount = parseNumericAmount(amount, 0);
    writes.push({ sheet: 'Sheet1', cell: 'C6', kind: 'date', value: isoDate });
    writes.push({ sheet: 'Sheet1', cell: 'F10', kind: 'number', value: supplyAmount });
  } else if (type === 'chemical') {
    writes.push({ sheet: '청주', cell: 'J2', kind: 'date', value: isoDate });
    const items = Array.isArray(chemicalItems) && chemicalItems.length > 0
      ? chemicalItems
      : DEFAULT_CHEMICAL_ITEMS;

    // 7~11행(기본 5개 약품) 업데이트; 추가 항목이 있으면 12~18행까지 확장 가능
    const maxRows = Math.min(items.length, 12);
    for (let i = 0; i < maxRows; i += 1) {
      const rowNum = 7 + i;
      const item = items[i] || {};
      const qty = parseNumericAmount(item.qty, 0);
      const price = parseNumericAmount(item.price, DEFAULT_CHEMICAL_ITEMS[i]?.price || 0);
      if (item.name) {
        writes.push({ sheet: '청주', cell: `B${rowNum}`, kind: 'text', value: String(item.name) });
      }
      if (item.unit) {
        writes.push({ sheet: '청주', cell: `D${rowNum}`, kind: 'text', value: String(item.unit) });
      }
      writes.push({ sheet: '청주', cell: `E${rowNum}`, kind: 'number', value: qty });
      writes.push({ sheet: '청주', cell: `F${rowNum}`, kind: 'number', value: price });
    }
  }

  const buffer = await runExcelExportScript({
    templatePath,
    exportSheet: meta.exportSheet,
    exportRange: meta.exportRange,
    writes,
  });

  return {
    buffer,
    label: meta.label,
    isoDate,
    templatePath,
  };
}

function cleanChemicalItemName(rawName) {
  return String(rawName || '')
    .replace(/\(\s*청주[^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildInvoiceExtractPrompt(type) {
  if (type === 'waterQuality') {
    return [
      '이 이미지는 한국 전자세금계산서입니다. 아래 항목을 정확히 읽어 JSON으로만 반환하세요.',
      '- date: "작성일자" 칸의 날짜 (YYYY-MM-DD 형식)',
      '- supplyAmount: 상단 "공급가액" 합계 숫자 (정수)',
      '- taxAmount: 상단 "세액" 합계 숫자 (정수)',
      '- totalAmount: 하단 "합계금액" 숫자 (정수)',
      '- bodAmount: 품목에 BOD/5항목 등 일반 수질검사가 별도로 있으면 그 공급가액 정수, 없고 MLSS만 있으면 0',
      '- mlssAmount: 품목 또는 비고에 MLSS 관련 청구가 있으면 그 공급가액 정수, 없으면 0',
      '응답 JSON 형식: {"date":"YYYY-MM-DD","supplyAmount":0,"taxAmount":0,"totalAmount":0,"bodAmount":0,"mlssAmount":0}',
    ].join('\n');
  }
  if (type === 'kit') {
    return [
      '이 이미지는 한국 전자세금계산서입니다. 아래 항목을 정확히 읽어 JSON으로만 반환하세요.',
      '- date: "작성일자" 칸의 날짜 (YYYY-MM-DD 형식)',
      '- supplyAmount: 상단 "공급가액" 숫자 (정수)',
      '- taxAmount: 상단 "세액" 숫자 (정수)',
      '- totalAmount: 하단 "합계금액" 숫자 (정수)',
      '응답 JSON 형식: {"date":"YYYY-MM-DD","supplyAmount":0,"taxAmount":0,"totalAmount":0}',
    ].join('\n');
  }
  return [
    '이 이미지는 수처리 약품 전자세금계산서입니다. 아래 항목을 정확히 읽어 JSON으로만 반환하세요.',
    '- date: "작성일자" 칸의 날짜 (YYYY-MM-DD 형식)',
    '- supplyAmount: 상단 "공급가액" 합계 숫자 (정수)',
    '- taxAmount: 상단 "세액" 합계 숫자 (정수)',
    '- totalAmount: 하단 "합계금액" 숫자 (정수)',
    '- items: 품목 표에 기재된 각 행의 배열. 각 원소는 {"name":"품목명","unit":"규격(예: kg)","qty":수량정수,"price":단가정수}',
    '  (품목명에서 "(청주(서울)휴게소)" 같은 현장 괄호 표기는 제외하고 순수 약품명만 적으세요)',
    '응답 JSON 형식: {"date":"YYYY-MM-DD","supplyAmount":0,"taxAmount":0,"totalAmount":0,"items":[{"name":"포도당 40%","unit":"kg","qty":1000,"price":860}]}',
  ].join('\n');
}

function getMimeTypeFromExt(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

function parseJsonFromGeminiText(rawText) {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * Gemini 비전으로 청주 계산서 이미지에서 작성일자·공급가액·약품 품목(수량/단가)을 자동 추출
 */
async function extractCheongjuInvoiceFields(targetYm, type, options = {}) {
  await getSiteVendorKeywords({ siteName: '청주휴게소(서울방향)' }).catch(() => null);
  const found = findCheongjuInvoiceFile(targetYm, type);
  if (!found || !fs.existsSync(found.fullPath)) {
    return { found: false, extracted: null, reason: '계산서 이미지가 없습니다.' };
  }

  const cacheKey = `${type}|${found.fullPath}|${found.mtimeMs}`;
  if (!options.force && invoiceExtractCache.has(cacheKey)) {
    return {
      found: true,
      fileName: found.fileName,
      extracted: invoiceExtractCache.get(cacheKey),
      cached: true,
    };
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '';
  if (!apiKey) {
    return { found: true, fileName: found.fileName, extracted: null, reason: 'Gemini API 키가 설정되지 않았습니다.' };
  }

  const imgBuffer = fs.readFileSync(found.fullPath);
  const base64Image = imgBuffer.toString('base64');
  const mimeType = getMimeTypeFromExt(found.fullPath);
  const prompt = buildInvoiceExtractPrompt(type);

  const requestBody = {
    contents: [
      {
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType, data: base64Image } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
    },
  };

  let parsed = null;
  let lastErr = null;
  for (const modelName of GEMINI_CANDIDATE_MODELS) {
    try {
      const response = await fetch(`${GEMINI_API_BASE}/${modelName}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });
      if (!response.ok) {
        const errText = await response.text();
        lastErr = new Error(`${modelName} HTTP ${response.status}: ${errText.slice(0, 160)}`);
        continue;
      }
      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!text) {
        lastErr = new Error(`${modelName} 빈 응답`);
        continue;
      }
      parsed = parseJsonFromGeminiText(text);
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!parsed) {
    throw lastErr || new Error('계산서 자동 판독에 실패했습니다.');
  }

  const date = parsed.date ? normalizeIsoDate(parsed.date, targetYm) : '';
  const supplyAmount = Math.max(0, Math.round(parseNumericAmount(parsed.supplyAmount, 0)));
  const taxAmount = Math.max(0, Math.round(parseNumericAmount(parsed.taxAmount, 0)));
  const totalAmount = Math.max(0, Math.round(parseNumericAmount(parsed.totalAmount, 0)));

  let extracted = { date, supplyAmount, taxAmount, totalAmount };

  if (type === 'waterQuality') {
    let bodAmount = Math.max(0, Math.round(parseNumericAmount(parsed.bodAmount, 0)));
    let mlssAmount = Math.max(0, Math.round(parseNumericAmount(parsed.mlssAmount, 0)));
    if (bodAmount === 0 && mlssAmount === 0 && supplyAmount > 0) {
      mlssAmount = supplyAmount;
    }
    extracted = { ...extracted, bodAmount, mlssAmount };
  } else if (type === 'kit') {
    extracted = { ...extracted, amount: supplyAmount };
  } else if (type === 'chemical') {
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items = rawItems
      .map((item) => ({
        name: cleanChemicalItemName(item?.name),
        unit: String(item?.unit || 'kg').trim() || 'kg',
        qty: Math.max(0, Math.round(parseNumericAmount(item?.qty, 0))),
        price: Math.max(0, Math.round(parseNumericAmount(item?.price, 0))),
      }))
      .filter((item) => item.name && (item.qty > 0 || item.price > 0));
    extracted = { ...extracted, items };
  }

  invoiceExtractCache.set(cacheKey, extracted);
  return {
    found: true,
    fileName: found.fileName,
    extracted,
    cached: false,
  };
}

module.exports = {
  STATEMENT_TEMPLATES,
  INVOICE_KEYWORDS_BY_TYPE,
  DEFAULT_CHEMICAL_ITEMS,
  findCheongjuInvoiceFile,
  generateCheongjuStatementPng,
  resolveStatementTemplatePath,
  extractCheongjuInvoiceFields,
};
