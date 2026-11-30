'use strict';

/**
 * hrAnnualExcelService.cjs
 * ─────────────────────────────────────────────────────────────────────────────
 * 연간 근태 및 출퇴근 종합 보고서 ExcelJS 기반 엑셀 추출 백엔드 서비스
 * - Sheet 1: 연간통합보고서 (연간 KPI 요약, 1월~12월 월별 실적 집계표, 상벌 타임라인, 연봉협상의견)
 * - Sheets 2 ~ 13: 1월 ~ 12월 만능달력 스타일 (Universal Calendar Style, 4-Row-per-Day Grid)
 * - Microsoft Excel 로컬 자동 실행(openInExcel) 및 base64 버퍼 반환
 */

const ExcelJS = require('exceljs');
const fs = require('fs');
const { buildExcelTempPath, openExcelFile } = require('./excelOpenService.cjs');

const DOW_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

const DAY_TYPE_OPTIONS = [
  { value: 'work', label: '정상근무', shortLabel: '근무', bg: '#dcfce7', color: '#15803d', border: '#86efac', isLeave: false, leaveWeight: 0 },
  { value: 'early_leave', label: '조퇴 (신청)', shortLabel: '조퇴', bg: '#ffe4e6', color: '#e11d48', border: '#fda4af', isLeave: false, leaveWeight: 0, isEarlyLeave: true },
  { value: 'regular_off', label: '정기휴무', shortLabel: '정기휴무', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1', isLeave: false, leaveWeight: 0 },
  { value: 'sub_leave', label: '대체휴무', shortLabel: '대체휴무', bg: '#cffafe', color: '#0e7490', border: '#67e8f9', isLeave: true, leaveWeight: 1 },
  { value: 'monthly_leave', label: '월차', shortLabel: '월차', bg: '#dbeafe', color: '#1d4ed8', border: '#93c5fd', isLeave: true, leaveWeight: 1 },
  { value: 'annual_leave', label: '연차', shortLabel: '연차', bg: '#e0e7ff', color: '#4338ca', border: '#a5b4fc', isLeave: true, leaveWeight: 1 },
  { value: 'family_leave', label: '경조사', shortLabel: '경조사', bg: '#f3e8ff', color: '#7e22ce', border: '#d8b4fe', isLeave: true, leaveWeight: 1 },
  { value: 'sick_leave', label: '병가', shortLabel: '병가', bg: '#fef3c7', color: '#b45309', border: '#fcd34d', isLeave: true, leaveWeight: 1 },
  { value: 'official_leave', label: '공가', shortLabel: '공가', bg: '#e0f2fe', color: '#0369a1', border: '#7dd3fc', isLeave: true, leaveWeight: 1 },
  { value: 'absent', label: '무단결근', shortLabel: '결근', bg: '#fee2e2', color: '#b91c1c', border: '#fca5a5', isLeave: false, leaveWeight: 0 },
];

const DAY_TYPE_MAP = Object.fromEntries(DAY_TYPE_OPTIONS.map((opt) => [opt.value, opt]));

const SALARY_RECOMMENDATION_MAP = {
  top: {
    value: 'top',
    label: '최우수 (인상 적극 권고)',
    shortLabel: '인상 적극 권고',
    badgeText: '최우수 · 적극인상',
  },
  high: {
    value: 'high',
    label: '우수 (인상 권고)',
    shortLabel: '인상 권고',
    badgeText: '우수 · 인상권고',
  },
  normal: {
    value: 'normal',
    label: '보통 (표준/동결)',
    shortLabel: '표준/동결',
    badgeText: '보통 · 표준동결',
  },
  review: {
    value: 'review',
    label: '미흡 (재계약·개선 검토)',
    shortLabel: '재계약·개선 검토',
    badgeText: '미흡 · 재계약검토',
  },
};

function getTodayKST() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  } catch {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return kst.toISOString().split('T')[0];
  }
}

/**
 * 6자리 또는 3자리 HEX 색상 코드를 ExcelJS용 8자리 ARGB 문자열로 변환
 */
function toArgb(hex, defaultAlpha = 'FF') {
  if (!hex || typeof hex !== 'string') return `${defaultAlpha}FFFFFF`;
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) return (defaultAlpha + clean).toUpperCase();
  if (clean.length === 8) return clean.toUpperCase();
  if (clean.length === 3) {
    const expanded = clean
      .split('')
      .map((c) => c + c)
      .join('');
    return (defaultAlpha + expanded).toUpperCase();
  }
  return `${defaultAlpha}FFFFFF`;
}

/**
 * 파일명에서 특수문자 제거
 */
function sanitizeFileNamePart(val, fallback = '현장') {
  const sanitized = String(val || '')
    .replace(/[<>:"/\\|?*]/g, '')
    .trim();
  return sanitized || fallback;
}

/**
 * 단일 일자의 근태 기록을 만능달력 4개 항목(근무구분, 출퇴근현황, 원격접속, 메모)으로 파싱
 */
function parseCalendarDay(rec, todayStr = getTodayKST()) {
  const hasIn = Boolean(rec?.checkIn && rec.checkIn !== '-');
  const hasOut = Boolean(rec?.checkOut && rec.checkOut !== '-');
  const hasAnyCheck = hasIn || hasOut;
  const isPendingFuture = Boolean(
    rec && (rec.isFuture || (rec.date > todayStr && !hasAnyCheck)) && !rec.hasManualOverride && !hasAnyCheck
  );

  // 1. 근무구분 (workType)
  let workTypeLabel = '정상근무';
  let workTypeColor = '#15803D';
  let workTypeBg = '#DCFCE7';

  if (isPendingFuture) {
    workTypeLabel = '예정 (미도래)';
    workTypeColor = '#94A3B8';
    workTypeBg = '#F1F5F9';
  } else if (rec?.dayType === 'regular_off') {
    workTypeLabel = '정상휴무 (정기휴무)';
    workTypeColor = '#475569';
    workTypeBg = '#F1F5F9';
  } else if (rec?.dayType === 'absent') {
    workTypeLabel = '무단결근';
    workTypeColor = '#B91C1C';
    workTypeBg = '#FEE2E2';
  } else if (rec?.dayType === 'early_leave') {
    workTypeLabel = '조퇴 (신청)';
    workTypeColor = '#E11D48';
    workTypeBg = '#FFE4E6';
  } else if (rec?.dayType === 'sub_leave' || rec?.dayType === 'half_am' || rec?.dayType === 'half_pm') {
    workTypeLabel = '대체휴무';
    workTypeColor = '#0E7490';
    workTypeBg = '#CFFAFE';
  } else if (rec?.dayType === 'monthly_leave') {
    workTypeLabel = '월차';
    workTypeColor = '#1D4ED8';
    workTypeBg = '#DBEAFE';
  } else if (rec?.dayType === 'annual_leave') {
    workTypeLabel = '연차';
    workTypeColor = '#4338CA';
    workTypeBg = '#E0E7FF';
  } else if (rec?.dayType === 'family_leave') {
    workTypeLabel = '경조사';
    workTypeColor = '#7E22CE';
    workTypeBg = '#F3E8FF';
  } else if (rec?.dayType === 'sick_leave') {
    workTypeLabel = '병가';
    workTypeColor = '#B45309';
    workTypeBg = '#FEF3C7';
  } else if (rec?.dayType === 'official_leave') {
    workTypeLabel = '공가';
    workTypeColor = '#0369A1';
    workTypeBg = '#E0F2FE';
  } else if (rec?.dayType === 'work') {
    workTypeLabel = '정상근무';
    workTypeColor = '#15803D';
    workTypeBg = '#DCFCE7';
  } else if (rec?.dayType && DAY_TYPE_MAP[rec.dayType]) {
    const meta = DAY_TYPE_MAP[rec.dayType];
    workTypeLabel = meta.label || rec.dayType;
    workTypeColor = meta.color || '#334155';
    workTypeBg = meta.bg || '#F1F5F9';
  }

  // 2. 출퇴근현황 (attendance)
  let attLabel = '기록없음 (-)';
  let attColor = '#94A3B8';
  let attBg = '#FFFFFF';

  const isLeave = Boolean(
    DAY_TYPE_MAP[rec?.dayType]?.isLeave ||
      ['sub_leave', 'monthly_leave', 'annual_leave', 'family_leave', 'sick_leave', 'official_leave'].includes(rec?.dayType)
  );

  const checkIn = rec?.checkIn || '-';
  const checkOut = rec?.checkOut || '-';

  if (isPendingFuture) {
    attLabel = '-';
    attColor = '#94A3B8';
    attBg = '#FFFFFF';
  } else if (rec?.dayType === 'regular_off') {
    attLabel = '휴무일 (-)';
    attColor = '#64748B';
    attBg = '#F8FAFC';
  } else if (rec?.dayType === 'absent') {
    attLabel = '미출근 (무단결근)';
    attColor = '#B91C1C';
    attBg = '#FEE2E2';
  } else if (isLeave) {
    const shortLabel = DAY_TYPE_MAP[rec?.dayType]?.shortLabel || '휴가';
    attLabel = `휴가 (${shortLabel})`;
    attColor = DAY_TYPE_MAP[rec?.dayType]?.color || '#4338CA';
    attBg = DAY_TYPE_MAP[rec?.dayType]?.bg || '#EEF2FF';
  } else {
    // 일반 근무일 출퇴근 현황
    const isAutoLogout = rec?.autoLogout || rec?.earlyType === '20시자동퇴근' || (typeof checkOut === 'string' && checkOut.startsWith('20:00'));
    if (isAutoLogout) {
      attLabel = `20시자동퇴근 (${hasIn ? checkIn : '09:00'}~20:00)`;
      attColor = '#EA580C';
      attBg = '#FFEDD5';
    } else if (rec?.lateType && rec?.earlyType === '일찍퇴근') {
      attLabel = `${rec.lateType}/${rec.earlyType} (${checkIn}~${checkOut})`;
      attColor = '#DC2626';
      attBg = '#FEE2E2';
    } else if (rec?.lateType) {
      attLabel = `${rec.lateType} (${checkIn}~${checkOut})`;
      attColor = '#D97706';
      attBg = '#FEF3C7';
    } else if (rec?.earlyType === '일찍퇴근') {
      attLabel = `일찍퇴근 (${checkIn}~${checkOut})`;
      attColor = '#EA580C';
      attBg = '#FFEDD5';
    } else if (rec?.dayType === 'early_leave') {
      attLabel = `조퇴신청 (${checkIn}~${checkOut})`;
      attColor = '#E11D48';
      attBg = '#FFE4E6';
    } else if (hasIn && hasOut) {
      attLabel = `정상출퇴근 (${checkIn}~${checkOut})`;
      attColor = '#15803D';
      attBg = '#F0FDF4';
    } else if (hasIn) {
      attLabel = `출근 (${checkIn}~미체크)`;
      attColor = '#B45309';
      attBg = '#FEF3C7';
    } else {
      attLabel = '기록없음 (-)';
      attColor = '#94A3B8';
      attBg = '#FFFFFF';
    }
  }

  // 3. 원격접속 (remote)
  let remoteLabel = '-';
  let remoteColor = '#94A3B8';
  let remoteBg = '#FFFFFF';

  if (isPendingFuture || (!hasAnyCheck && (rec?.dayType === 'regular_off' || isLeave || rec?.dayType === 'absent'))) {
    remoteLabel = '-';
    remoteColor = '#94A3B8';
    remoteBg = '#FFFFFF';
  } else if (Boolean(rec?.remoteDetected)) {
    remoteLabel = `⚠️ 원격접속 (${rec?.remoteType || '비정상감지'})`;
    remoteColor = '#B91C1C';
    remoteBg = '#FEE2E2';
  } else if (rec?.locationMatched === false) {
    remoteLabel = '⚠️ 위치불일치';
    remoteColor = '#B45309';
    remoteBg = '#FEF3C7';
  } else {
    remoteLabel = '현장 직접접속 (정상)';
    remoteColor = '#0F766E';
    remoteBg = '#F0FDFA';
  }

  // 4. 메모(사유) (memo)
  const memoParts = [];
  if (rec?.leaveReason) memoParts.push(`휴가:${rec.leaveReason}`);
  if (rec?.lateReason) memoParts.push(`지각:${rec.lateReason}`);
  if (rec?.earlyLeaveReason) memoParts.push(`조퇴:${rec.earlyLeaveReason}`);
  if (rec?.isPenaltyExcused) memoParts.push('[참작면제]');

  const fullText = memoParts.join(' / ');
  const hasMemo = fullText.length > 0;
  const displayText = hasMemo
    ? fullText.length > 16
      ? `${fullText.slice(0, 16)}...`
      : fullText
    : '-';
  const memoColor = hasMemo ? '#334155' : '#94A3B8';
  const memoBg = hasMemo ? '#F8FAFC' : '#FFFFFF';

  return {
    isPendingFuture,
    workType: { label: workTypeLabel, color: workTypeColor, bg: workTypeBg, isPending: isPendingFuture },
    attendance: { label: attLabel, color: attColor, bg: attBg },
    remote: { label: remoteLabel, color: remoteColor, bg: remoteBg, isAlert: Boolean(rec?.remoteDetected || rec?.locationMatched === false) },
    memo: { fullText: fullText || '-', displayText, color: memoColor, bg: memoBg, hasMemo },
  };
}

/**
 * 만능달력 주차별 그리드 생성 헬퍼
 */
function buildMonthlyUniversalCalendarWeeks(year, month, dailyRecords = {}) {
  const recordsMap = Array.isArray(dailyRecords)
    ? Object.fromEntries(
        dailyRecords.map((r) => [
          r.date || `${year}-${String(month).padStart(2, '0')}-${String(r.day).padStart(2, '0')}`,
          r,
        ])
      )
    : dailyRecords || {};

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstDow = new Date(year, month - 1, 1).getDay(); // 0 = Sun .. 6 = Sat
  const todayStr = getTodayKST();

  const weeks = [];
  let currentWeek = [];

  // 앞쪽 빈 요일 채우기
  for (let i = 0; i < firstDow; i++) {
    currentWeek.push({
      day: null,
      dateStr: null,
      dow: i,
      isOutOfMonth: true,
      record: null,
      workType: { label: '', color: '#94A3B8', bg: '#F8FAFC', isPending: false },
      attendance: { label: '', color: '#94A3B8', bg: '#F8FAFC' },
      remote: { label: '', color: '#94A3B8', bg: '#F8FAFC' },
      memo: { fullText: '', displayText: '', color: '#CBD5E1', bg: '#F8FAFC', hasMemo: false },
    });
  }

  // 당월 일자 채우기
  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dow = new Date(year, month - 1, day).getDay();
    const rec = recordsMap[dateStr] || {
      date: dateStr,
      day,
      dow,
      dayType: 'work',
      checkIn: '-',
      checkOut: '-',
      autoLogout: false,
      leaveReason: '',
      lateReason: '',
      earlyLeaveReason: '',
      isPenaltyExcused: false,
      remoteDetected: false,
      remoteType: '',
      remoteEvidence: '',
      locationMatched: true,
      isFuture: dateStr > todayStr,
    };

    const parsed = parseCalendarDay(rec, todayStr);
    currentWeek.push({
      day,
      dateStr,
      dow,
      isOutOfMonth: false,
      record: rec,
      ...parsed,
    });

    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
  }

  // 뒷쪽 빈 요일 채우기
  if (currentWeek.length > 0) {
    while (currentWeek.length < 7) {
      const dow = currentWeek.length;
      currentWeek.push({
        day: null,
        dateStr: null,
        dow,
        isOutOfMonth: true,
        record: null,
        workType: { label: '', color: '#94A3B8', bg: '#F8FAFC', isPending: false },
        attendance: { label: '', color: '#94A3B8', bg: '#F8FAFC' },
        remote: { label: '', color: '#94A3B8', bg: '#F8FAFC' },
        memo: { fullText: '', displayText: '', color: '#CBD5E1', bg: '#F8FAFC', hasMemo: false },
      });
    }
    weeks.push(currentWeek);
  }

  return weeks;
}

/**
 * 엑셀 셀 스타일 일괄 적용 헬퍼
 */
function applyCellStyle(cell, {
  text = null,
  font = {},
  fill = null,
  border = null,
  alignment = {},
  note = null,
}) {
  if (text !== null && text !== undefined) {
    cell.value = text;
  }
  if (font) {
    cell.font = {
      name: '맑은 고딕',
      size: 10,
      color: { argb: 'FF0F172A' },
      ...font,
    };
  }
  if (fill) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: toArgb(fill) },
    };
  }
  if (border) {
    cell.border = border;
  }
  if (alignment) {
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true,
      ...alignment,
    };
  }
  if (note) {
    cell.note = String(note);
  }
}

const standardBorders = {
  thin: {
    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  },
  header: {
    top: { style: 'medium', color: { argb: 'FF0F172A' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  },
  summary: {
    top: { style: 'double', color: { argb: 'FF3B82F6' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'double', color: { argb: 'FF3B82F6' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  },
};

/**
 * Sheet 1: 연간통합보고서 생성
 */
function buildAnnualSummarySheet(workbook, annualSummary, year) {
  const ws = workbook.addWorksheet('연간통합보고서', {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
    },
  });

  // 19개 컬럼 너비 설정
  ws.columns = [
    { width: 13 }, // 1. 구분(월)
    { width: 11 }, // 2. 실근무일
    { width: 11 }, // 3. 정상출근
    { width: 11 }, // 4. 정상퇴근
    { width: 13 }, // 5. 20시자동퇴근
    { width: 9 },  // 6. 지각
    { width: 14 }, // 7. 조퇴/일찍퇴근
    { width: 14 }, // 8. 정상휴무(정기)
    { width: 11 }, // 9. 무단결근
    { width: 13 }, // 10. 휴가사용(총계)
    { width: 11 }, // 11. 대체휴무
    { width: 9 },  // 12. 연차
    { width: 9 },  // 13. 월차
    { width: 16 }, // 14. 경조/병가/공가
    { width: 15 }, // 15. 원격접속(비정상)
    { width: 11 }, // 16. 근태벌점
    { width: 10 }, // 17. 상벌점
    { width: 13 }, // 18. 고과점수(%)
    { width: 10 }, // 19. 등급
  ];

  const {
    workerName = '현장관리자',
    siteName = '현장명',
    position = '현장소장',
    phone = '-',
    annualAvgScore = 100,
    annualGrade = 'S',
    annualGradeInfo = {},
    annualRank = 1,
    totalWorkers = 1,
    annualWorkDays = 0,
    annualNormalCheckInCount = 0,
    annualNormalCheckOutCount = 0,
    annualEarlyClockOutCount = 0,
    annualEarlyLeaveCount = 0,
    annualLateCount = 0,
    annualAutoLogoutCount = 0,
    annualRegularOffDays = 0,
    annualAbsentDays = 0,
    annualTotalLeaveDays = 0,
    annualLeaveBreakdown = {},
    annualRemoteDetectedCount = 0,
    annualFinalAttendancePenalty = 0,
    annualNetRewardPenalty = 0,
    annualRewardPenaltyTimeline = [],
    salaryRecommendation = 'normal',
    annualComment = '',
    isAnnualConfirmed = false,
    annualConfirmedAt = null,
    monthlySummaries = [],
  } = annualSummary || {};

  // 1. 대형 상단 타이틀 배너 (A1:S2)
  ws.mergeCells('A1:S2');
  const titleCell = ws.getCell('A1');
  applyCellStyle(titleCell, {
    text: `${year}년도 근무자 연간 근태 및 출퇴근 종합 보고서`,
    font: { size: 16, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: '#1E3A8A',
    alignment: { horizontal: 'center', vertical: 'middle' },
  });
  ws.getRow(1).height = 24;
  ws.getRow(2).height = 24;

  // 2. 여백
  ws.getRow(3).height = 10;

  // 3. 근무자 기본 인적사항 및 연간 고과 등급 요약 테이블 (Row 4, Row 5)
  const infoCols = [
    { label: '현장(사업소)명', span: 'A4:C4', valSpan: 'A5:C5', val: siteName },
    { label: '근무자 성명', span: 'D4:E4', valSpan: 'D5:E5', val: workerName },
    { label: '직책', span: 'F4:G4', valSpan: 'F5:G5', val: position },
    { label: '연락처', span: 'H4:J4', valSpan: 'H5:J5', val: phone || '-' },
    { label: '연간 평균 고과점수', span: 'K4:L4', valSpan: 'K5:L5', val: `${annualAvgScore}%` },
    { label: '연간 종합등급', span: 'M4:N4', valSpan: 'M5:N5', val: `${annualGrade}등급 (${annualGradeInfo?.shortLabel || '우수'})` },
    { label: '전국 순위', span: 'O4:P4', valSpan: 'O5:P5', val: `${annualRank}위 / ${totalWorkers}명` },
    { label: '출력 기준일', span: 'Q4:S4', valSpan: 'Q5:S5', val: `${getTodayKST()} 기준` },
  ];

  infoCols.forEach((col) => {
    ws.mergeCells(col.span);
    const topCell = ws.getCell(col.span.split(':')[0]);
    applyCellStyle(topCell, {
      text: col.label,
      font: { size: 9.5, bold: true, color: { argb: 'FF334155' } },
      fill: '#F1F5F9',
      border: standardBorders.thin,
    });

    ws.mergeCells(col.valSpan);
    const valCell = ws.getCell(col.valSpan.split(':')[0]);
    applyCellStyle(valCell, {
      text: col.val,
      font: { size: 10, bold: true, color: { argb: 'FF0F172A' } },
      fill: '#FFFFFF',
      border: standardBorders.thin,
    });
  });
  ws.getRow(4).height = 22;
  ws.getRow(5).height = 24;

  // 4. 여백
  ws.getRow(6).height = 10;

  // 5. 연간 핵심 KPI Summary Box (Row 7 Header, Row 8 Values)
  const kpiCols = [
    { label: '연간 실근무일수', span: 'A7:B7', valSpan: 'A8:B8', val: `${annualWorkDays}일`, fill: '#F8FAFC', fontColor: '#0F172A' },
    { label: '정상출근', span: 'C7:D7', valSpan: 'C8:D8', val: `${annualNormalCheckInCount}회`, fill: '#F0FDF4', fontColor: '#15803D' },
    { label: '정상퇴근', span: 'E7:F7', valSpan: 'E8:F8', val: `${annualNormalCheckOutCount}회`, fill: '#F0FDF4', fontColor: '#15803D' },
    { label: '20시자동퇴근', span: 'G7:H7', valSpan: 'G8:H8', val: `${annualAutoLogoutCount}회`, fill: '#FFF7ED', fontColor: '#EA580C' },
    { label: '지각/조퇴', span: 'I7:J7', valSpan: 'I8:J8', val: `${annualLateCount + annualEarlyLeaveCount + annualEarlyClockOutCount}회`, fill: '#FEF2F2', fontColor: '#DC2626' },
    { label: '정상휴무(정기)', span: 'K7:L7', valSpan: 'K8:L8', val: `${annualRegularOffDays}일`, fill: '#F8FAFC', fontColor: '#475569' },
    { label: '무단결근', span: 'M7:N7', valSpan: 'M8:N8', val: `${annualAbsentDays}일`, fill: annualAbsentDays > 0 ? '#FEE2E2' : '#F8FAFC', fontColor: annualAbsentDays > 0 ? '#B91C1C' : '#475569' },
    { label: '총 휴가사용', span: 'O7:P7', valSpan: 'O8:P8', val: `${annualTotalLeaveDays}일`, fill: '#EEF2FF', fontColor: '#4338CA' },
    { label: '원격접속 적발', span: 'Q7:S7', valSpan: 'Q8:S8', val: `${annualRemoteDetectedCount}회`, fill: annualRemoteDetectedCount > 0 ? '#FEE2E2' : '#F0FDFA', fontColor: annualRemoteDetectedCount > 0 ? '#B91C1C' : '#0F766E' },
  ];

  kpiCols.forEach((kpi) => {
    ws.mergeCells(kpi.span);
    const topCell = ws.getCell(kpi.span.split(':')[0]);
    applyCellStyle(topCell, {
      text: kpi.label,
      font: { size: 9, bold: true, color: { argb: 'FFFFFFFF' } },
      fill: '#0F172A',
      border: standardBorders.thin,
    });

    ws.mergeCells(kpi.valSpan);
    const valCell = ws.getCell(kpi.valSpan.split(':')[0]);
    applyCellStyle(valCell, {
      text: kpi.val,
      font: { size: 11, bold: true, color: { argb: toArgb(kpi.fontColor) } },
      fill: kpi.fill,
      border: standardBorders.thin,
    });
  });
  ws.getRow(7).height = 20;
  ws.getRow(8).height = 26;

  // 6. 섹션 헤더 Row 9
  ws.getRow(9).height = 14;
  ws.mergeCells('A10:S10');
  const secTitle = ws.getCell('A10');
  applyCellStyle(secTitle, {
    text: '■ 1월 ~ 12월 월별 근태 실적 및 종합 고과 내역',
    font: { size: 11, bold: true, color: { argb: 'FF0F172A' } },
    alignment: { horizontal: 'left', vertical: 'middle' },
  });
  ws.getRow(10).height = 24;

  // 7. 월별 테이블 헤더 Row 11 (19열)
  const monthlyHeaders = [
    '구분(월)',
    '실근무일',
    '정상출근',
    '정상퇴근',
    '20시자동퇴근',
    '지각',
    '조퇴/일찍퇴근',
    '정상휴무(정기)',
    '무단결근',
    '휴가사용(총계)',
    '대체휴무',
    '연차',
    '월차',
    '경조/병가/공가',
    '원격접속(비정상)',
    '근태벌점',
    '상벌점',
    '고과점수(%)',
    '등급',
  ];

  const headerRow = ws.getRow(11);
  monthlyHeaders.forEach((title, idx) => {
    const colNum = idx + 1;
    const cell = headerRow.getCell(colNum);
    applyCellStyle(cell, {
      text: title,
      font: { size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } },
      fill: '#1E293B',
      border: standardBorders.header,
    });
  });
  headerRow.height = 28;

  // 8. 1월 ~ 12월 월별 데이터 행 (Rows 12 ~ 23)
  const monthMap = Object.fromEntries((monthlySummaries || []).map((m) => [m.month, m]));

  for (let m = 1; m <= 12; m++) {
    const rowIdx = 11 + m;
    const row = ws.getRow(rowIdx);
    const mSum = monthMap[m] || {
      month: m,
      workDays: 0,
      normalCheckInCount: 0,
      normalCheckOutCount: 0,
      autoLogoutCount: 0,
      lateCount: 0,
      earlyLeaveCount: 0,
      earlyClockOutCount: 0,
      regularOffDays: 0,
      absentDays: 0,
      totalLeaveDays: 0,
      leaveBreakdown: {},
      remoteDetectedCount: 0,
      finalAttendancePenalty: 0,
      netRewardPenalty: 0,
      finalPercentage: 100,
      grade: 'S',
    };

    const rowBg = m % 2 === 0 ? '#F8FAFC' : '#FFFFFF';
    const subLeave = mSum.leaveBreakdown?.sub_leave || 0;
    const annualLeave = mSum.leaveBreakdown?.annual_leave || 0;
    const monthlyLeave = mSum.leaveBreakdown?.monthly_leave || 0;
    const otherLeave =
      (mSum.leaveBreakdown?.family_leave || 0) +
      (mSum.leaveBreakdown?.sick_leave || 0) +
      (mSum.leaveBreakdown?.official_leave || 0);
    const earlyTotal = (mSum.earlyLeaveCount || 0) + (mSum.earlyClockOutCount || 0);

    const values = [
      `${m}월`,
      `${mSum.workDays || 0}일`,
      `${mSum.normalCheckInCount || 0}회`,
      `${mSum.normalCheckOutCount || 0}회`,
      `${mSum.autoLogoutCount || 0}회`,
      `${mSum.lateCount || 0}회`,
      `${earlyTotal}회`,
      `${mSum.regularOffDays || 0}일`,
      `${mSum.absentDays || 0}일`,
      `${mSum.totalLeaveDays || 0}일`,
      `${subLeave}일`,
      `${annualLeave}일`,
      `${monthlyLeave}일`,
      `${otherLeave}일`,
      `${mSum.remoteDetectedCount || 0}회`,
      `${mSum.finalAttendancePenalty || 0}점`,
      `${(mSum.netRewardPenalty || 0) >= 0 ? '+' : ''}${mSum.netRewardPenalty || 0}점`,
      `${mSum.finalPercentage || 0}%`,
      `${mSum.grade || '-'}`,
    ];

    values.forEach((val, idx) => {
      const colNum = idx + 1;
      const cell = row.getCell(colNum);
      let cellBg = rowBg;
      let cellFontColor = '#0F172A';
      let isBold = false;

      if (idx === 0) {
        cellFontColor = '#1E3A8A';
        isBold = true;
      } else if (idx === 14 && (mSum.remoteDetectedCount || 0) > 0) {
        cellBg = '#FEE2E2';
        cellFontColor = '#B91C1C';
        isBold = true;
      } else if (idx === 8 && (mSum.absentDays || 0) > 0) {
        cellBg = '#FEE2E2';
        cellFontColor = '#B91C1C';
        isBold = true;
      } else if (idx === 17) {
        isBold = true;
      } else if (idx === 18) {
        isBold = true;
        if (mSum.grade === 'S') cellFontColor = '#6D28D9';
        else if (mSum.grade === 'A') cellFontColor = '#1D4ED8';
        else if (mSum.grade === 'B') cellFontColor = '#15803D';
        else if (mSum.grade === 'C') cellFontColor = '#B45309';
        else cellFontColor = '#B91C1C';
      }

      applyCellStyle(cell, {
        text: val,
        font: { size: 9.5, bold: isBold, color: { argb: toArgb(cellFontColor) } },
        fill: cellBg,
        border: standardBorders.thin,
      });
    });
    row.height = 22;
  }

  // 9. 연간 합계 및 평균 행 (Row 24)
  const summaryRow = ws.getRow(24);
  const otherLeaveAnnual =
    (annualLeaveBreakdown.family_leave || 0) +
    (annualLeaveBreakdown.sick_leave || 0) +
    (annualLeaveBreakdown.official_leave || 0);
  const earlyTotalAnnual = (annualEarlyLeaveCount || 0) + (annualEarlyClockOutCount || 0);

  const summaryValues = [
    '연간 합계/평균',
    `${annualWorkDays}일`,
    `${annualNormalCheckInCount}회`,
    `${annualNormalCheckOutCount}회`,
    `${annualAutoLogoutCount}회`,
    `${annualLateCount}회`,
    `${earlyTotalAnnual}회`,
    `${annualRegularOffDays}일`,
    `${annualAbsentDays}일`,
    `${annualTotalLeaveDays}일`,
    `${annualLeaveBreakdown.sub_leave || 0}일`,
    `${annualLeaveBreakdown.annual_leave || 0}일`,
    `${annualLeaveBreakdown.monthly_leave || 0}일`,
    `${otherLeaveAnnual}일`,
    `${annualRemoteDetectedCount}회`,
    `${annualFinalAttendancePenalty}점`,
    `${annualNetRewardPenalty >= 0 ? '+' : ''}${annualNetRewardPenalty}점`,
    `${annualAvgScore}% (평균)`,
    `${annualGrade}`,
  ];

  summaryValues.forEach((val, idx) => {
    const colNum = idx + 1;
    const cell = summaryRow.getCell(colNum);
    applyCellStyle(cell, {
      text: val,
      font: { size: 10, bold: true, color: { argb: 'FF1E3A8A' } },
      fill: '#EEF2FF',
      border: standardBorders.summary,
    });
  });
  summaryRow.height = 26;

  // 10. 여백
  ws.getRow(25).height = 14;

  // 11. 하단 섹션: 연간 상벌점 타임라인 및 연봉협상 의견 (Row 26부터)
  ws.mergeCells('A26:S26');
  const bottomSecTitle = ws.getCell('A26');
  applyCellStyle(bottomSecTitle, {
    text: '■ 연간 상벌점 부여 내역 및 종합 평가 의견',
    font: { size: 11, bold: true, color: { argb: 'FF0F172A' } },
    alignment: { horizontal: 'left', vertical: 'middle' },
  });
  ws.getRow(26).height = 24;

  // 상벌점 테이블 헤더 Row 27
  const rpHeaders = [
    { span: 'A27:B27', text: '발생일자' },
    { span: 'C27:C27', text: '대상월' },
    { span: 'D27:E27', text: '구분' },
    { span: 'F27:I27', text: '상벌 항목' },
    { span: 'J27:K27', text: '점수' },
    { span: 'L27:S27', text: '상세 사유 및 비고' },
  ];

  rpHeaders.forEach((h) => {
    if (h.span.includes(':') && h.span.split(':')[0] !== h.span.split(':')[1]) {
      ws.mergeCells(h.span);
    }
    const c = ws.getCell(h.span.split(':')[0]);
    applyCellStyle(c, {
      text: h.text,
      font: { size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } },
      fill: '#334155',
      border: standardBorders.thin,
    });
  });
  ws.getRow(27).height = 22;

  let currentRpRow = 28;
  if (!annualRewardPenaltyTimeline || annualRewardPenaltyTimeline.length === 0) {
    ws.mergeCells(`A${currentRpRow}:S${currentRpRow}`);
    const emptyCell = ws.getCell(`A${currentRpRow}`);
    applyCellStyle(emptyCell, {
      text: '연간 부여된 상벌점(포상/징계) 내역이 없습니다.',
      font: { size: 9.5, color: { argb: 'FF64748B' } },
      fill: '#FFFFFF',
      border: standardBorders.thin,
    });
    ws.getRow(currentRpRow).height = 22;
    currentRpRow += 1;
  } else {
    annualRewardPenaltyTimeline.forEach((item) => {
      const isReward = (item.points || 0) >= 0;
      const ptsText = `${isReward ? '+' : ''}${item.points || 0}점`;
      const ptsColor = isReward ? '#15803D' : '#B91C1C';
      const ptsBg = isReward ? '#F0FDF4' : '#FEF2F2';

      ws.mergeCells(`A${currentRpRow}:B${currentRpRow}`);
      applyCellStyle(ws.getCell(`A${currentRpRow}`), {
        text: item.date || `${year}년`,
        font: { size: 9.5, color: { argb: 'FF0F172A' } },
        border: standardBorders.thin,
      });

      applyCellStyle(ws.getCell(`C${currentRpRow}`), {
        text: item.month ? `${item.month}월` : '-',
        font: { size: 9.5, color: { argb: 'FF0F172A' } },
        border: standardBorders.thin,
      });

      ws.mergeCells(`D${currentRpRow}:E${currentRpRow}`);
      applyCellStyle(ws.getCell(`D${currentRpRow}`), {
        text: isReward ? '포상가점' : '징계벌점',
        font: { size: 9.5, bold: true, color: { argb: toArgb(ptsColor) } },
        fill: ptsBg,
        border: standardBorders.thin,
      });

      ws.mergeCells(`F${currentRpRow}:I${currentRpRow}`);
      applyCellStyle(ws.getCell(`F${currentRpRow}`), {
        text: item.title || '-',
        font: { size: 9.5, bold: true, color: { argb: 'FF0F172A' } },
        alignment: { horizontal: 'left', vertical: 'middle' },
        border: standardBorders.thin,
      });

      ws.mergeCells(`J${currentRpRow}:K${currentRpRow}`);
      applyCellStyle(ws.getCell(`J${currentRpRow}`), {
        text: ptsText,
        font: { size: 9.5, bold: true, color: { argb: toArgb(ptsColor) } },
        border: standardBorders.thin,
      });

      ws.mergeCells(`L${currentRpRow}:S${currentRpRow}`);
      applyCellStyle(ws.getCell(`L${currentRpRow}`), {
        text: item.reason || '-',
        font: { size: 9.5, color: { argb: 'FF475569' } },
        alignment: { horizontal: 'left', vertical: 'middle' },
        border: standardBorders.thin,
      });

      ws.getRow(currentRpRow).height = 22;
      currentRpRow += 1;
    });
  }

  // 12. 연봉협상 종합 평가 의견 박스
  currentRpRow += 1;
  const salaryMeta = SALARY_RECOMMENDATION_MAP[salaryRecommendation] || {
    label: '보통 (표준/동결)',
    badgeText: '보통 · 표준동결',
  };

  ws.mergeCells(`A${currentRpRow}:C${currentRpRow + 1}`);
  applyCellStyle(ws.getCell(`A${currentRpRow}`), {
    text: '연봉협상 권고 등급',
    font: { size: 9.5, bold: true, color: { argb: 'FF334155' } },
    fill: '#F1F5F9',
    border: standardBorders.thin,
  });

  ws.mergeCells(`D${currentRpRow}:F${currentRpRow + 1}`);
  applyCellStyle(ws.getCell(`D${currentRpRow}`), {
    text: salaryMeta.label,
    font: { size: 10.5, bold: true, color: { argb: 'FF1E3A8A' } },
    fill: '#EFF6FF',
    border: standardBorders.thin,
  });

  ws.mergeCells(`G${currentRpRow}:H${currentRpRow + 1}`);
  applyCellStyle(ws.getCell(`G${currentRpRow}`), {
    text: '종합 평가 의견',
    font: { size: 9.5, bold: true, color: { argb: 'FF334155' } },
    fill: '#F1F5F9',
    border: standardBorders.thin,
  });

  ws.mergeCells(`I${currentRpRow}:S${currentRpRow + 1}`);
  applyCellStyle(ws.getCell(`I${currentRpRow}`), {
    text: annualComment || '연간 고과 평가 의견이 아직 등록되지 않았습니다.',
    font: { size: 9.5, color: { argb: 'FF0F172A' } },
    alignment: { horizontal: 'left', vertical: 'middle', wrapText: true },
    border: standardBorders.thin,
  });

  ws.getRow(currentRpRow).height = 24;
  ws.getRow(currentRpRow + 1).height = 24;

  // 최종 확정 상태 배너
  currentRpRow += 2;
  ws.mergeCells(`A${currentRpRow}:S${currentRpRow}`);
  applyCellStyle(ws.getCell(`A${currentRpRow}`), {
    text: isAnnualConfirmed
      ? `✅ 본 연간 고과 보고서는 최종 확정 완료되었습니다. (확정시각: ${annualConfirmedAt || '확인됨'})`
      : '📝 본 연간 고과 보고서는 현재 작성/검토 진행 중인 상태입니다. (미확정)',
    font: {
      size: 9.5,
      bold: true,
      color: { argb: isAnnualConfirmed ? 'FF15803D' : 'FFB45309' },
    },
    fill: isAnnualConfirmed ? '#DCFCE7' : '#FEF3C7',
    border: standardBorders.thin,
  });
  ws.getRow(currentRpRow).height = 24;
}

/**
 * Sheets 2 ~ 13: 1월 ~ 12월 만능달력 스타일 (Universal Calendar Style) 생성
 */
function buildMonthlyUniversalCalendarSheet(workbook, mSum, year) {
  const m = mSum.month;
  const sheetName = `${m}월`;
  const ws = workbook.addWorksheet(sheetName, {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
    },
  });

  // 8개 컬럼 너비 설정
  ws.columns = [
    { width: 14 },
    { width: 23 },
    { width: 23 },
    { width: 23 },
    { width: 23 },
    { width: 23 },
    { width: 23 },
    { width: 23 },
  ];

  const siteName = mSum.siteName || '현장';
  const workerName = mSum.workerName || '관리자';

  // 1. 시트 최상단 배너 (A1:H1)
  ws.mergeCells('A1:H1');
  const bannerCell = ws.getCell('A1');
  applyCellStyle(bannerCell, {
    text: `${year}년 ${m}월 일별 근태 상세 만능달력 (${siteName} - ${workerName})`,
    font: { size: 14, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: '#1E3A8A',
    alignment: { horizontal: 'center', vertical: 'middle' },
  });
  ws.getRow(1).height = 34;

  // 2. 월간 핵심 요약 스트립 (A2:H2)
  ws.mergeCells('A2:H2');
  const stripCell = ws.getCell('A2');
  const earlyTotal = (mSum.earlyLeaveCount || 0) + (mSum.earlyClockOutCount || 0);
  const summaryStripText = `실근무: ${mSum.workDays || 0}일 | 정상출근: ${mSum.normalCheckInCount || 0}회 | 정상퇴근: ${mSum.normalCheckOutCount || 0}회 | 자동퇴근: ${mSum.autoLogoutCount || 0}회 | 지각: ${mSum.lateCount || 0}회 | 조퇴: ${earlyTotal}회 | 정상휴무: ${mSum.regularOffDays || 0}일 | 결근: ${mSum.absentDays || 0}일 | 휴가: ${mSum.totalLeaveDays || 0}회 | 원격접속: ${mSum.remoteDetectedCount || 0}회 | 당월점수: ${mSum.finalPercentage || 0}% (${mSum.grade || '-'}등급)`;

  applyCellStyle(stripCell, {
    text: summaryStripText,
    font: { size: 10, bold: true, color: { argb: 'FF334155' } },
    fill: '#F1F5F9',
    alignment: { horizontal: 'center', vertical: 'middle' },
  });
  ws.getRow(2).height = 24;

  // 3. 여백 Row 3
  ws.getRow(3).height = 8;

  // 4. 달력 요일 헤더 Row 4
  const dowHeaderTitles = [
    { title: '주차 / 구분', fill: '#334155', color: '#FFFFFF' },
    { title: '일요일 (SUN)', fill: '#FEE2E2', color: '#DC2626' },
    { title: '월요일 (MON)', fill: '#F1F5F9', color: '#0F172A' },
    { title: '화요일 (TUE)', fill: '#F1F5F9', color: '#0F172A' },
    { title: '수요일 (WED)', fill: '#F1F5F9', color: '#0F172A' },
    { title: '목요일 (THU)', fill: '#F1F5F9', color: '#0F172A' },
    { title: '금요일 (FRI)', fill: '#F1F5F9', color: '#0F172A' },
    { title: '토요일 (SAT)', fill: '#DBEAFE', color: '#2563EB' },
  ];

  const headerRow = ws.getRow(4);
  dowHeaderTitles.forEach((h, idx) => {
    const colNum = idx + 1;
    const c = headerRow.getCell(colNum);
    applyCellStyle(c, {
      text: h.title,
      font: { size: 10, bold: true, color: { argb: toArgb(h.color) } },
      fill: h.fill,
      border: standardBorders.thin,
    });
  });
  headerRow.height = 26;

  // 5. 만능달력 주차별 5행씩 렌더링
  const weeks = buildMonthlyUniversalCalendarWeeks(year, m, mSum.dailyList || {});
  let currentRow = 5;

  const weekTopBorder = {
    top: { style: 'medium', color: { argb: 'FF64748B' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  };
  const weekBottomBorder = {
    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'medium', color: { argb: 'FF64748B' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  };

  weeks.forEach((week, wIdx) => {
    // 5-1. 일자 행 (Date Header Row)
    const dateRow = ws.getRow(currentRow);
    applyCellStyle(dateRow.getCell(1), {
      text: `${wIdx + 1}주차 일자`,
      font: { size: 9.5, bold: true, color: { argb: 'FF334155' } },
      fill: '#E2E8F0',
      border: weekTopBorder,
    });

    week.forEach((cData, dow) => {
      const colNum = dow + 2;
      const cell = dateRow.getCell(colNum);
      if (cData.isOutOfMonth) {
        applyCellStyle(cell, {
          text: '',
          fill: '#F1F5F9',
          border: weekTopBorder,
        });
      } else {
        const dColor = dow === 0 ? '#DC2626' : dow === 6 ? '#2563EB' : '#0F172A';
        applyCellStyle(cell, {
          text: `${cData.day}일 (${DOW_NAMES[dow]})`,
          font: { size: 10, bold: true, color: { argb: toArgb(dColor) } },
          fill: dow === 0 ? '#FEF2F2' : dow === 6 ? '#EFF6FF' : '#F8FAFC',
          border: weekTopBorder,
        });
      }
    });
    dateRow.height = 23;

    // 5-2. 첫째 입력행 - ① 근무구분
    const workTypeRow = ws.getRow(currentRow + 1);
    applyCellStyle(workTypeRow.getCell(1), {
      text: '① 근무구분',
      font: { size: 9, bold: true, color: { argb: 'FF475569' } },
      fill: '#F8FAFC',
      border: standardBorders.thin,
    });

    week.forEach((cData, dow) => {
      const colNum = dow + 2;
      const cell = workTypeRow.getCell(colNum);
      if (cData.isOutOfMonth) {
        applyCellStyle(cell, { text: '', fill: '#F1F5F9', border: standardBorders.thin });
      } else {
        applyCellStyle(cell, {
          text: cData.workType.label,
          font: { size: 9.5, bold: true, color: { argb: toArgb(cData.workType.color) } },
          fill: cData.workType.bg,
          border: standardBorders.thin,
        });
      }
    });
    workTypeRow.height = 26;

    // 5-3. 둘째 입력행 - ② 출퇴근현황
    const attRow = ws.getRow(currentRow + 2);
    applyCellStyle(attRow.getCell(1), {
      text: '② 출퇴근현황',
      font: { size: 9, bold: true, color: { argb: 'FF475569' } },
      fill: '#F8FAFC',
      border: standardBorders.thin,
    });

    week.forEach((cData, dow) => {
      const colNum = dow + 2;
      const cell = attRow.getCell(colNum);
      if (cData.isOutOfMonth) {
        applyCellStyle(cell, { text: '', fill: '#F1F5F9', border: standardBorders.thin });
      } else {
        applyCellStyle(cell, {
          text: cData.attendance.label,
          font: { size: 9.5, bold: true, color: { argb: toArgb(cData.attendance.color) } },
          fill: cData.attendance.bg,
          border: standardBorders.thin,
        });
      }
    });
    attRow.height = 26;

    // 5-4. 셋째 입력행 - ③ 원격접속
    const remoteRow = ws.getRow(currentRow + 3);
    applyCellStyle(remoteRow.getCell(1), {
      text: '③ 원격접속',
      font: { size: 9, bold: true, color: { argb: 'FF475569' } },
      fill: '#F8FAFC',
      border: standardBorders.thin,
    });

    week.forEach((cData, dow) => {
      const colNum = dow + 2;
      const cell = remoteRow.getCell(colNum);
      if (cData.isOutOfMonth) {
        applyCellStyle(cell, { text: '', fill: '#F1F5F9', border: standardBorders.thin });
      } else {
        applyCellStyle(cell, {
          text: cData.remote.label,
          font: { size: 9.5, bold: true, color: { argb: toArgb(cData.remote.color) } },
          fill: cData.remote.bg,
          border: standardBorders.thin,
        });
      }
    });
    remoteRow.height = 26;

    // 5-5. 넷째 입력행 - ④ 메모(사유)
    const memoRow = ws.getRow(currentRow + 4);
    applyCellStyle(memoRow.getCell(1), {
      text: '④ 메모(사유)',
      font: { size: 9, bold: true, color: { argb: 'FF475569' } },
      fill: '#F8FAFC',
      border: weekBottomBorder,
    });

    week.forEach((cData, dow) => {
      const colNum = dow + 2;
      const cell = memoRow.getCell(colNum);
      if (cData.isOutOfMonth) {
        applyCellStyle(cell, { text: '', fill: '#F1F5F9', border: weekBottomBorder });
      } else {
        applyCellStyle(cell, {
          text: cData.memo.displayText,
          font: {
            size: 9,
            bold: cData.memo.hasMemo,
            italic: !cData.memo.hasMemo,
            color: { argb: toArgb(cData.memo.color) },
          },
          fill: cData.memo.bg,
          border: weekBottomBorder,
          note: cData.memo.hasMemo && cData.memo.fullText ? cData.memo.fullText : null,
        });
      }
    });
    memoRow.height = 26;

    currentRow += 5;
  });

  // 6. 여백
  ws.getRow(currentRow).height = 12;
  currentRow += 1;

  // 7. 하단 [당월 상세 메모·사유 전문 및 상벌점 기록] 테이블
  ws.mergeCells(`A${currentRow}:H${currentRow}`);
  const memoSecTitle = ws.getCell(`A${currentRow}`);
  applyCellStyle(memoSecTitle, {
    text: `■ [${m}월 상세 메모·사유 전문 및 상벌점 기록]`,
    font: { size: 11, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: '#1E293B',
    alignment: { horizontal: 'left', vertical: 'middle' },
  });
  ws.getRow(currentRow).height = 26;
  currentRow += 1;

  // 헤더 행
  const detailHeaders = [
    { span: `A${currentRow}:A${currentRow}`, text: '일자(요일)' },
    { span: `B${currentRow}:B${currentRow}`, text: '구분' },
    { span: `C${currentRow}:F${currentRow}`, text: '상세 내용 및 사유 전문' },
    { span: `G${currentRow}:G${currentRow}`, text: '벌점/가점' },
    { span: `H${currentRow}:H${currentRow}`, text: '비고' },
  ];

  detailHeaders.forEach((h) => {
    if (h.span.includes(':') && h.span.split(':')[0] !== h.span.split(':')[1]) {
      ws.mergeCells(h.span);
    }
    const c = ws.getCell(h.span.split(':')[0]);
    applyCellStyle(c, {
      text: h.text,
      font: { size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } },
      fill: '#475569',
      border: standardBorders.thin,
    });
  });
  ws.getRow(currentRow).height = 24;
  currentRow += 1;

  // 일별 특이 메모/사유 및 상벌점 수집
  const detailRows = [];
  const dailyList = mSum.dailyList || [];

  dailyList.forEach((rec) => {
    const dow = new Date(rec.date).getDay();
    const parsed = parseCalendarDay(rec);
    const hasPenalty = (rec.autoPenaltyPoints || 0) < 0;
    const hasExcused = Boolean(rec.isPenaltyExcused);
    const isRemote = Boolean(rec.remoteDetected);
    const isLocationFail = rec.locationMatched === false;

    if (parsed.memo.hasMemo || hasPenalty || hasExcused || isRemote || isLocationFail) {
      let category = parsed.workType.label;
      if (isRemote) category = '원격접속 감지';
      else if (isLocationFail) category = '위치불일치';
      else if (rec.lateType) category = rec.lateType;
      else if (rec.earlyType) category = rec.earlyType;

      const impact = hasExcused
        ? `0점 (참작면제, 원벌점 ${rec.autoPenaltyPoints}점)`
        : `${rec.finalPenaltyPoints || 0}점`;

      detailRows.push({
        date: `${rec.date} (${DOW_NAMES[dow]})`,
        category,
        content: parsed.memo.fullText !== '-' ? parsed.memo.fullText : (rec.remoteEvidence || category),
        impact,
        remarks: hasExcused ? '관리자 참작 승인' : (isRemote ? '비정상 원격접속' : '정상보고'),
      });
    }
  });

  // 당월 상벌점 추가
  (mSum.rewardPenaltyList || []).forEach((rp) => {
    detailRows.push({
      date: rp.date || `${year}-${String(m).padStart(2, '0')}`,
      category: (rp.points || 0) >= 0 ? '포상가점' : '징계벌점',
      content: `${rp.title || ''}${rp.reason ? ` (${rp.reason})` : ''}`,
      impact: `${(rp.points || 0) >= 0 ? '+' : ''}${rp.points || 0}점`,
      remarks: '수기 등록',
    });
  });

  if (detailRows.length === 0) {
    ws.mergeCells(`A${currentRow}:H${currentRow}`);
    const emptyC = ws.getCell(`A${currentRow}`);
    applyCellStyle(emptyC, {
      text: '당월 등록된 특이 사유 및 상벌점 내역이 없습니다.',
      font: { size: 9.5, color: { argb: 'FF64748B' } },
      fill: '#FFFFFF',
      border: standardBorders.thin,
    });
    ws.getRow(currentRow).height = 24;
    currentRow += 1;
  } else {
    detailRows.forEach((item) => {
      ws.getCell(`A${currentRow}`).value = item.date;
      applyCellStyle(ws.getCell(`A${currentRow}`), {
        font: { size: 9.5, color: { argb: 'FF0F172A' } },
        border: standardBorders.thin,
      });

      ws.getCell(`B${currentRow}`).value = item.category;
      applyCellStyle(ws.getCell(`B${currentRow}`), {
        font: { size: 9.5, bold: true, color: { argb: 'FF1E3A8A' } },
        border: standardBorders.thin,
      });

      ws.mergeCells(`C${currentRow}:F${currentRow}`);
      applyCellStyle(ws.getCell(`C${currentRow}`), {
        text: item.content,
        font: { size: 9.5, color: { argb: 'FF334155' } },
        alignment: { horizontal: 'left', vertical: 'middle' },
        border: standardBorders.thin,
      });

      ws.getCell(`G${currentRow}`).value = item.impact;
      applyCellStyle(ws.getCell(`G${currentRow}`), {
        font: { size: 9.5, bold: true, color: { argb: 'FF0F172A' } },
        border: standardBorders.thin,
      });

      ws.getCell(`H${currentRow}`).value = item.remarks;
      applyCellStyle(ws.getCell(`H${currentRow}`), {
        font: { size: 9.5, color: { argb: 'FF64748B' } },
        border: standardBorders.thin,
      });

      ws.getRow(currentRow).height = 22;
      currentRow += 1;
    });
  }
}

/**
 * 🚀 근무자 연간 근태 및 출퇴근 종합 보고서 엑셀 생성 메인 서비스
 *
 * @param {Object} options
 * @param {Object} options.annualSummary - 연간 고과 집계 객체
 * @param {number} [options.year] - 연도 (예: 2026)
 * @param {'summary_only'|'full_13_sheets'} [options.exportMode='full_13_sheets']
 * @param {boolean} [options.openInExcel=true]
 * @returns {Promise<{ fileName: string, filePath: string, base64Buffer: string }>}
 */
async function generateAnnualReportExcel({
  annualSummary,
  year = new Date().getFullYear(),
  exportMode = 'full_13_sheets',
  openInExcel = true,
}) {
  if (!annualSummary) {
    throw new Error('연간 고과 데이터(annualSummary)가 전달되지 않았습니다.');
  }

  const WorkbookClass = ExcelJS.Workbook || (ExcelJS.default && ExcelJS.default.Workbook) || ExcelJS;
  const workbook = new WorkbookClass();

  workbook.creator = 'Wastewater Treatment Plant Admin HR System';
  workbook.lastModifiedBy = 'Wastewater Treatment Plant Admin';
  workbook.created = new Date();
  workbook.modified = new Date();

  const monthlySummaries = annualSummary.monthlySummaries || [];
  const getMonthSummaryObj = (m) =>
    monthlySummaries.find((s) => s.month === m) || {
      month: m,
      siteName: annualSummary.siteName,
      workerName: annualSummary.workerName,
      workDays: 0,
      normalCheckInCount: 0,
      normalCheckOutCount: 0,
      autoLogoutCount: 0,
      lateCount: 0,
      earlyLeaveCount: 0,
      earlyClockOutCount: 0,
      regularOffDays: 0,
      absentDays: 0,
      totalLeaveDays: 0,
      leaveBreakdown: {},
      remoteDetectedCount: 0,
      finalAttendancePenalty: 0,
      netRewardPenalty: 0,
      finalPercentage: 100,
      grade: 'S',
      dailyList: [],
      rewardPenaltyList: [],
    };

  if (typeof exportMode === 'string' && exportMode.startsWith('month_')) {
    const targetMonth = Number(exportMode.replace('month_', '')) || 1;
    buildMonthlyUniversalCalendarSheet(workbook, getMonthSummaryObj(targetMonth), year);
  } else {
    // 1. Sheet 1: 연간통합보고서 생성
    buildAnnualSummarySheet(workbook, annualSummary, year);

    // 2. Sheets 2 ~ 13: 1월 ~ 12월 만능달력 시트 생성 (full_13_sheets 모드일 때)
    if (exportMode === 'full_13_sheets') {
      for (let m = 1; m <= 12; m++) {
        buildMonthlyUniversalCalendarSheet(workbook, getMonthSummaryObj(m), year);
      }
    }
  }

  // 3. 엑셀 버퍼 작성
  const buffer = await workbook.xlsx.writeBuffer();

  // 4. 파일명 산출
  const siteName = sanitizeFileNamePart(annualSummary.siteName, '현장');
  const workerName = sanitizeFileNamePart(annualSummary.workerName, '근무자');
  let modeSuffix = '13개시트통합';
  if (exportMode === 'summary_only') {
    modeSuffix = '연간통합요약';
  } else if (typeof exportMode === 'string' && exportMode.startsWith('month_')) {
    const targetMonth = Number(exportMode.replace('month_', '')) || 1;
    modeSuffix = `${targetMonth}월만능달력`;
  }
  const timestamp = Date.now().toString().slice(-5);
  const fileName = `${year}년도_${siteName}_${workerName}_근태보고서_${modeSuffix}_${timestamp}.xlsx`;

  // 5. 로컬 임시 폴더에 파일 저장
  const filePath = buildExcelTempPath('osoo-hr-annual', fileName);
  fs.writeFileSync(filePath, Buffer.from(buffer));

  // 6. Microsoft Excel 프로그램으로 바로 오픈 (openInExcel !== false)
  let openedInExcel = false;
  if (openInExcel !== false) {
    try {
      openedInExcel = await openExcelFile(filePath);
    } catch (openErr) {
      console.warn('[hrAnnualExcelService] Excel 파일 열기 실패:', openErr.message);
    }
  }

  return {
    fileName,
    filePath,
    openedInExcel,
  };
}

module.exports = {
  generateAnnualReportExcel,
  buildAnnualSummarySheet,
  buildMonthlyUniversalCalendarSheet,
  parseCalendarDay,
  buildMonthlyUniversalCalendarWeeks,
  toArgb,
  DOW_NAMES,
  standardBorders,
};
