/**
 * hrAnnualExcelExportService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * 연간 근태 및 출퇴근 종합 보고서 엑셀 내보내기 서비스
 * - Vite 7 번들러 최적화: ExcelJS 무거운 Node 의존성은 백엔드(hrAnnualExcelService.cjs)로 이전
 * - 프론트엔드는 apiClient를 통해 백엔드에 엑셀 생성 및 PC 로컬 Excel 자동 열기 요청
 * - 반환된 base64 버퍼를 브라우저 다운로드로 연동하여 브라우저/Electron 양방향 완벽 지원
 * - UI용 만능달력 그리드 빌더(buildMonthlyUniversalCalendarWeeks) 및 파서 함수 보존
 */

import { apiClient } from '../../../core/api';
import {
  DAY_TYPE_MAP,
  getGradeInfo,
  getTodayKST,
} from '../constants/hrEvaluationConstants';
import { SALARY_RECOMMENDATION_MAP } from '../constants/hrAnnualConstants';

export const DOW_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * 6자리 또는 3자리 HEX 색상 코드를 ARGB 문자열로 변환
 */
export function toArgb(hex, defaultAlpha = 'FF') {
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
export function sanitizeFileNamePart(val, fallback = '현장') {
  const sanitized = String(val || '')
    .replace(/[<>:"/\\|?*]/g, '')
    .trim();
  return sanitized || fallback;
}

/**
 * 단일 일자의 근태 기록을 만능달력 4개 항목(근무구분, 출퇴근현황, 원격접속, 메모)으로 파싱
 */
export function parseCalendarDay(rec, todayStr = getTodayKST()) {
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
 * React UI 컴포넌트 및 보고서 화면에서 사용하는
 * 4-row 만능달력 주차별 그리드 생성 헬퍼
 */
export function buildMonthlyUniversalCalendarWeeks(year, month, dailyRecords = {}) {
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
 * 브라우저 환경에서 Blob을 통한 파일 다운로드 트리거
 */
export function triggerBrowserDownload(buffer, fileName) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  if (window.navigator && window.navigator.msSaveOrOpenBlob) {
    window.navigator.msSaveOrOpenBlob(blob, fileName);
    return;
  }

  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    window.URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * 🚀 근무자 연간 근태 및 출퇴근 종합 보고서 엑셀 내보내기 메인 함수
 *
 * @param {Object} options
 * @param {Object} options.annualSummary - calculateWorkerAnnualSummary 결과 객체
 * @param {number} [options.year] - 연도 (예: 2026)
 * @param {'summary_only'|'full_13_sheets'} [options.exportMode='full_13_sheets'] - 출력 모드
 * @param {boolean} [options.openInExcel=true] - 생성 후 Microsoft Excel 프로그램으로 자동 열기 여부
 * @returns {Promise<{ fileName: string, filePath: string }>}
 */
export async function exportWorkerAnnualReportExcel({
  annualSummary,
  year = new Date().getFullYear(),
  exportMode = 'full_13_sheets',
  openInExcel = true,
}) {
  if (!annualSummary) {
    throw new Error('연간 고과 데이터(annualSummary)가 전달되지 않았습니다.');
  }

  // 1. 백엔드 Node(ExcelJS)에 엑셀 파일 생성 및 PC 로컬 Excel 자동 열기 요청
  //    (저장은 사용자가 열린 엑셀에서 직접 닫을 때/원할 때 처리하도록 브라우저 중복 다운로드 생략)
  const res = await apiClient.post('/api/hr-evaluation/export-annual-excel', {
    annualSummary,
    year,
    exportMode,
    openInExcel,
  });

  const { fileName, filePath, base64Buffer, openedInExcel } = res?.result || {};

  // 2. 만약 백엔드에서 Excel 자동 열기를 하지 않은 경우(openInExcel === false)에만 브라우저 다운로드 실행
  if (!openedInExcel && openInExcel === false && base64Buffer && fileName && typeof window !== 'undefined') {
    try {
      const binaryString = window.atob(base64Buffer);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      triggerBrowserDownload(bytes.buffer, fileName);
    } catch (downloadErr) {
      console.warn('[hrAnnualExcelExportService] 브라우저 다운로드 트리거 실패:', downloadErr);
    }
  }

  return { fileName, filePath };
}
