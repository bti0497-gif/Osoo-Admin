import React, { useState, useMemo } from 'react';
import { DAY_TYPE_MAP, GRADE_CRITERIA } from '../constants/hrEvaluationConstants';
import {
  exportWorkerAnnualReportExcel,
  buildMonthlyUniversalCalendarWeeks as importedBuildMonthlyUniversalCalendarWeeks,
} from '../services/hrAnnualExcelExportService';

/**
 * 📅 요일 라벨 (일요일 시작 0: SUN ~ 6: SAT)
 */
const CALENDAR_DOW_HEADERS = [
  { dow: 0, label: '일 (SUN)', color: '#dc2626' },
  { dow: 1, label: '월 (MON)', color: '#1e293b' },
  { dow: 2, label: '화 (TUE)', color: '#1e293b' },
  { dow: 3, label: '수 (WED)', color: '#1e293b' },
  { dow: 4, label: '목 (THU)', color: '#1e293b' },
  { dow: 5, label: '금 (FRI)', color: '#1e293b' },
  { dow: 6, label: '토 (SAT)', color: '#2563eb' },
];

/**
 * 🛠️ 로컬 안전 폴백: 월별 만능달력 주차별 7열(일~토) 데이터 그리드 생성
 */
export function localBuildMonthlyUniversalCalendarWeeks(year, month, dailyList = []) {
  const daysInMonth = new Date(year, month, 0).getDate();
  const recordMap = new Map();

  (dailyList || []).forEach((rec) => {
    if (rec?.day) recordMap.set(Number(rec.day), rec);
    if (rec?.date) recordMap.set(rec.date, rec);
  });

  const firstDow = new Date(year, month - 1, 1).getDay(); // 0(SUN) ~ 6(SAT)
  const weeks = [];
  let currentWeekDays = [];

  // 1일 이전 앞선 빈 요일 채우기
  for (let i = 0; i < firstDow; i++) {
    currentWeekDays.push(null);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dateObj = new Date(year, month - 1, d);
    const dow = dateObj.getDay();
    const existing = recordMap.get(d) || recordMap.get(dateStr);

    const rec = existing || {
      day: d,
      date: dateStr,
      dow,
      dayType: 'work',
      checkIn: '-',
      checkOut: '-',
      autoLogout: false,
      leaveReason: '',
      lateReason: '',
      earlyLeaveReason: '',
      remoteDetected: false,
    };

    // ① 근무구분 메타
    const hasAnyCheck = Boolean((rec.checkIn && rec.checkIn !== '-') || (rec.checkOut && rec.checkOut !== '-'));
    const isPendingFuture = Boolean(rec.isFuture && !rec.hasManualOverride && !hasAnyCheck);
    const dtMeta = isPendingFuture
      ? { label: '예정 (미도래)', shortLabel: '예정', bg: '#f8fafc', color: '#94a3b8', border: '#e2e8f0', isLeave: false }
      : DAY_TYPE_MAP[rec.dayType] || DAY_TYPE_MAP.work;
    let workTypeLabel = dtMeta.label || '정상근무';
    if (isPendingFuture) workTypeLabel = '예정 (미도래)';
    else if (rec.dayType === 'work') workTypeLabel = '정상근무';
    else if (rec.dayType === 'regular_off') workTypeLabel = '정상휴무';
    else if (rec.dayType === 'absent') workTypeLabel = '무단결근';
    else if (rec.dayType === 'early_leave') workTypeLabel = '조퇴(신청)';
    else if (rec.dayType === 'sub_leave') workTypeLabel = '대체휴무';

    // ② 출퇴근현황 텍스트
    let attendanceStatus = '정상출퇴근';
    const isAutoLogout =
      !isPendingFuture &&
      (rec.autoLogout ||
        rec.earlyType === '20시자동퇴근' ||
        (typeof rec.checkOut === 'string' && rec.checkOut.startsWith('20:00')));

    if (isPendingFuture) {
      attendanceStatus = '-';
    } else if (rec.dayType === 'regular_off') {
      attendanceStatus = '휴무일 (-)';
    } else if (rec.dayType === 'absent') {
      attendanceStatus = '미출근 (무단결근)';
    } else if (dtMeta.isLeave && (!rec.checkIn || rec.checkIn === '-')) {
      attendanceStatus = `${dtMeta.shortLabel} (-)`;
    } else if (isAutoLogout) {
      attendanceStatus = `20시자동퇴근 (${rec.checkIn || '08:50'}~20:00)`;
    } else if (rec.lateType && rec.earlyType === '일찍퇴근') {
      attendanceStatus = `${rec.lateType}/일찍퇴근 (${rec.checkIn || '-'}~${rec.checkOut || '-'})`;
    } else if (rec.lateType) {
      attendanceStatus = `${rec.lateType} (${rec.checkIn || '-'}~${rec.checkOut || '-'})`;
    } else if (rec.earlyType === '일찍퇴근') {
      attendanceStatus = `일찍퇴근 (${rec.checkIn || '-'}~${rec.checkOut || '-'})`;
    } else if (rec.dayType === 'early_leave') {
      attendanceStatus = `조퇴 (${rec.checkIn || '-'}~${rec.checkOut || '-'})`;
    } else if ((rec.checkIn && rec.checkIn !== '-') || (rec.checkOut && rec.checkOut !== '-')) {
      attendanceStatus = `정상출퇴근 (${rec.checkIn || '-'}~${rec.checkOut || '-'})`;
    } else {
      attendanceStatus = '기록없음 (-)';
    }

    // ③ 원격접속여부
    const isRemote = Boolean(
      !isPendingFuture &&
        (rec.remoteDetected ||
          rec.isRemote ||
          rec.isRemoteDetected ||
          (rec.remoteType && rec.remoteType !== 'none') ||
          (rec.memo && rec.memo.includes('원격')))
    );
    let remoteStatus = '현장 직접접속 (정상)';
    if (isPendingFuture) {
      remoteStatus = '-';
    } else if (isRemote) {
      remoteStatus = `⚠️ 원격접속 (${rec.remoteType || '비정상감지'})`;
    } else if (rec.dayType === 'regular_off' || rec.dayType === 'absent' || (dtMeta.isLeave && (!rec.checkIn || rec.checkIn === '-'))) {
      remoteStatus = '-';
    } else if (!hasAnyCheck) {
      remoteStatus = '-';
    }

    // ④ 메모/사유 (통합)
    const reasonParts = [
      rec.leaveReason ? `휴가:${rec.leaveReason}` : '',
      rec.lateReason ? `지각:${rec.lateReason}` : '',
      rec.earlyLeaveReason ? `조퇴:${rec.earlyLeaveReason}` : '',
      rec.isPenaltyExcused ? '[참작면제]' : '',
      rec.memo,
      rec.reason,
    ].filter((s) => typeof s === 'string' && s.trim());
    const fullMemo = reasonParts.join(' / ');
    const displayMemo = fullMemo.length > 18 ? `${fullMemo.slice(0, 18)}...` : fullMemo || '-';

    currentWeekDays.push({
      day: d,
      date: dateStr,
      dow,
      dayType: rec.dayType,
      dtMeta,
      workTypeLabel,
      attendanceStatus,
      isAutoLogout,
      isLate: Boolean(rec.lateType),
      isEarlyLeave: rec.dayType === 'early_leave' || rec.earlyType === '일찍퇴근',
      isRemote,
      remoteStatus,
      fullMemo,
      displayMemo,
      rawRecord: rec,
    });

    if (currentWeekDays.length === 7) {
      weeks.push({
        weekNumber: weeks.length + 1,
        days: currentWeekDays,
      });
      currentWeekDays = [];
    }
  }

  // 마지막 주 빈 요일 채우기
  if (currentWeekDays.length > 0) {
    while (currentWeekDays.length < 7) {
      currentWeekDays.push(null);
    }
    weeks.push({
      weekNumber: weeks.length + 1,
      days: currentWeekDays,
    });
  }

  return weeks;
}

/**
 * 만능달력 주차 생성기 (임포트 함수 우선, 실패/미정의 시 로컬 폴백)
 */
const buildCalendarWeeksSafe = (year, month, dailyList) => {
  return localBuildMonthlyUniversalCalendarWeeks(year, month, dailyList);
};

/**
 * 📑 연간 근태 종합 보고서 (13개 시트: 통합요약 + 1월~12월 만능달력 상세) 워크스페이스
 */
export function HrAnnualReportWorkspace({
  year,
  month: initialMonth = 1,
  annualSummary,
  workers = [],
  selectedWorkerId,
  onSelectWorker,
  onChangeYear,
}) {
  // 출력 범위 선택: 'full_13_sheets' (기본값) | 'summary_only'
  const [exportScope, setExportScope] = useState('full_13_sheets');
  // 시트 탭 선택: 'summary' | 1 .. 12
  const [activeSheet, setActiveSheet] = useState('summary');
  // 엑셀 출력 진행 중 상태
  const [isExporting, setIsExporting] = useState(false);

  // 근무자 정보
  const workerName = annualSummary?.workerName || '근무자';
  const siteName = annualSummary?.siteName || '현장';
  const position = annualSummary?.position || '현장소장';
  const monthlySummaries = annualSummary?.monthlySummaries || [];

  // 월별 정밀 집계 데이터 계산
  const computedMonthlyStats = useMemo(() => {
    return Array.from({ length: 12 }, (_, idx) => {
      const m = idx + 1;
      const mSum = monthlySummaries.find((s) => s.month === m) || {};
      const dList = mSum.dailyList || [];

      let normalIn = 0;
      let normalOut = 0;
      let autoLogout = mSum.autoLogoutCount || 0;
      let late = mSum.lateCount || 0;
      let early = mSum.earlyLeaveCount || 0;
      let remoteCount = 0;
      let regOff = mSum.regularOffDays || 0;
      let absent = mSum.leaveBreakdown?.absent || 0;
      let totalLeave = mSum.totalLeaveDays || 0;
      let subLeave = mSum.leaveBreakdown?.sub_leave || 0;
      let annualLeave = mSum.leaveBreakdown?.annual_leave || 0;
      let monthlyLeave = mSum.leaveBreakdown?.monthly_leave || 0;
      let familyLeave = mSum.leaveBreakdown?.family_leave || 0;
      let sickLeave = mSum.leaveBreakdown?.sick_leave || 0;
      let officialLeave = mSum.leaveBreakdown?.official_leave || 0;
      let specialLeave = familyLeave + sickLeave + officialLeave;

      if (dList.length > 0) {
        let calcNormalIn = 0;
        let calcNormalOut = 0;
        let calcRemote = 0;
        let calcEarlyClockOut = 0;
        let calcAbsent = 0;

        dList.forEach((d) => {
          const hasIn = d.checkIn && d.checkIn !== '-';
          const hasOut = d.checkOut && d.checkOut !== '-';
          const isAbsent = d.dayType === 'absent';

          if (isAbsent) calcAbsent += 1;
          if (hasIn && !d.lateType && !isAbsent) calcNormalIn += 1;

          const isAuto =
            d.autoLogout ||
            d.earlyType === '20시자동퇴근' ||
            (typeof d.checkOut === 'string' && d.checkOut.startsWith('20:00'));
          const isEarly = d.earlyType === '일찍퇴근' || d.dayType === 'early_leave';
          if (hasOut && !isAuto && !isEarly && !isAbsent) calcNormalOut += 1;
          if (isEarly) calcEarlyClockOut += 1;

          if (
            d.remoteDetected ||
            d.isRemote ||
            d.isRemoteDetected ||
            (d.remoteType && d.remoteType !== 'none') ||
            (d.memo && d.memo.includes('원격'))
          ) {
            calcRemote += 1;
          }
        });

        normalIn = mSum.normalCheckInCount !== undefined ? mSum.normalCheckInCount : calcNormalIn;
        normalOut = mSum.normalCheckOutCount !== undefined ? mSum.normalCheckOutCount : calcNormalOut;
        remoteCount = mSum.remoteDetectedCount !== undefined ? mSum.remoteDetectedCount : calcRemote;
        if (mSum.leaveBreakdown?.absent === undefined && calcAbsent > 0) {
          absent = calcAbsent;
        }
      }

      return {
        month: m,
        workDays: mSum.workDays || 0,
        normalCheckInCount: normalIn,
        normalCheckOutCount: normalOut,
        autoLogoutCount: autoLogout,
        lateCount: late,
        earlyCount: early,
        regularOffDays: regOff,
        absentDays: absent,
        totalLeaveDays: totalLeave,
        subLeave,
        annualLeave,
        monthlyLeave,
        specialLeave,
        remoteDetectedCount: remoteCount,
        finalAttendancePenalty: mSum.finalAttendancePenalty || 0,
        netRewardPenalty: mSum.netRewardPenalty || 0,
        finalPercentage: mSum.finalPercentage !== undefined ? mSum.finalPercentage : 100,
        grade: mSum.grade || 'A',
        gradeInfo: mSum.gradeInfo,
        rewardPenaltyList: mSum.rewardPenaltyList || [],
        dailyList: dList,
      };
    });
  }, [monthlySummaries]);

  // 연간 종합 합계 및 평균 통계
  const annualStatsTotals = useMemo(() => {
    const sumWorkDays = computedMonthlyStats.reduce((acc, m) => acc + m.workDays, 0);
    const sumNormalIn = computedMonthlyStats.reduce((acc, m) => acc + m.normalCheckInCount, 0);
    const sumNormalOut = computedMonthlyStats.reduce((acc, m) => acc + m.normalCheckOutCount, 0);
    const sumAutoLogout = computedMonthlyStats.reduce((acc, m) => acc + m.autoLogoutCount, 0);
    const sumLate = computedMonthlyStats.reduce((acc, m) => acc + m.lateCount, 0);
    const sumEarly = computedMonthlyStats.reduce((acc, m) => acc + m.earlyCount, 0);
    const sumRegOff = computedMonthlyStats.reduce((acc, m) => acc + m.regularOffDays, 0);
    const sumAbsent = computedMonthlyStats.reduce((acc, m) => acc + m.absentDays, 0);
    const sumTotalLeave = computedMonthlyStats.reduce((acc, m) => acc + m.totalLeaveDays, 0);
    const sumSubLeave = computedMonthlyStats.reduce((acc, m) => acc + m.subLeave, 0);
    const sumAnnualLeave = computedMonthlyStats.reduce((acc, m) => acc + m.annualLeave, 0);
    const sumMonthlyLeave = computedMonthlyStats.reduce((acc, m) => acc + m.monthlyLeave, 0);
    const sumSpecialLeave = computedMonthlyStats.reduce((acc, m) => acc + m.specialLeave, 0);
    const sumRemote = computedMonthlyStats.reduce((acc, m) => acc + m.remoteDetectedCount, 0);
    const sumAttendancePenalty = computedMonthlyStats.reduce((acc, m) => acc + m.finalAttendancePenalty, 0);
    const sumNetRewardPenalty = computedMonthlyStats.reduce((acc, m) => acc + m.netRewardPenalty, 0);

    return {
      workDays: annualSummary?.annualWorkDays ?? sumWorkDays,
      normalCheckInCount: annualSummary?.annualNormalCheckInCount ?? sumNormalIn,
      normalCheckOutCount: annualSummary?.annualNormalCheckOutCount ?? sumNormalOut,
      autoLogoutCount: annualSummary?.annualAutoLogoutCount ?? sumAutoLogout,
      lateCount: annualSummary?.annualLateCount ?? sumLate,
      earlyCount: annualSummary?.annualEarlyLeaveCount ?? sumEarly,
      regularOffDays: annualSummary?.annualRegularOffDays ?? sumRegOff,
      absentDays: annualSummary?.annualLeaveBreakdown?.absent ?? sumAbsent,
      totalLeaveDays: annualSummary?.annualTotalLeaveDays ?? sumTotalLeave,
      subLeave: annualSummary?.annualLeaveBreakdown?.sub_leave ?? sumSubLeave,
      annualLeave: annualSummary?.annualLeaveBreakdown?.annual_leave ?? sumAnnualLeave,
      monthlyLeave: annualSummary?.annualLeaveBreakdown?.monthly_leave ?? sumMonthlyLeave,
      specialLeave:
        ((annualSummary?.annualLeaveBreakdown?.family_leave || 0) +
          (annualSummary?.annualLeaveBreakdown?.sick_leave || 0) +
          (annualSummary?.annualLeaveBreakdown?.official_leave || 0)) ||
        sumSpecialLeave,
      remoteDetectedCount: annualSummary?.annualRemoteDetectedCount ?? sumRemote,
      finalAttendancePenalty: annualSummary?.annualFinalAttendancePenalty ?? sumAttendancePenalty,
      netRewardPenalty: annualSummary?.annualNetRewardPenalty ?? sumNetRewardPenalty,
      avgScore: annualSummary?.annualAvgScore ?? 100,
      grade: annualSummary?.annualGrade ?? 'A',
      gradeInfo: annualSummary?.annualGradeInfo,
    };
  }, [computedMonthlyStats, annualSummary]);

  // 엑셀 내보내기 핸들러
  const handleExportExcel = async (scopeToUse = exportScope) => {
    if (typeof exportWorkerAnnualReportExcel !== 'function') {
      alert('엑셀 출력 서비스를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.');
      return;
    }
    setIsExporting(true);
    try {
      await exportWorkerAnnualReportExcel({
        annualSummary,
        year,
        exportMode: scopeToUse, // 'full_13_sheets' | 'summary_only'
      });
    } catch (err) {
      console.error('[HrAnnualReportWorkspace] 엑셀 내보내기 실패:', err);
      alert(`엑셀 파일 생성 중 오류가 발생했습니다: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  // 현재 선택된 월의 만능달력 주차 데이터 (정규화: 엑셀 서비스 배열 및 로컬 구조 호환)
  const activeMonthNum = typeof activeSheet === 'number' ? activeSheet : 1;
  const activeMonthStat = computedMonthlyStats[activeMonthNum - 1] || {};
  const activeMonthWeeks = useMemo(() => {
    if (activeSheet === 'summary') return [];
    const rawWeeks = buildCalendarWeeksSafe(year, activeMonthNum, activeMonthStat.dailyList);
    if (!Array.isArray(rawWeeks)) return [];

    return rawWeeks.map((weekItem, wIdx) => {
      const weekNumber = Array.isArray(weekItem) ? wIdx + 1 : (weekItem.weekNumber || wIdx + 1);
      const rawDays = Array.isArray(weekItem) ? weekItem : (weekItem.days || []);

      const days = rawDays.map((d, colIdx) => {
        if (!d || d.isOutOfMonth || d.day === null || d.day === undefined) {
          return null;
        }

        const dtMeta = d.dtMeta || DAY_TYPE_MAP[d.dayType || d.record?.dayType] || DAY_TYPE_MAP.work;
        const workTypeLabel = d.workType?.label || d.workTypeLabel || dtMeta.label || '정상근무';
        const workTypeBg = d.workType?.bg || dtMeta.bg || '#f1f5f9';
        const workTypeColor = d.workType?.color || dtMeta.color || '#334155';
        const workTypeBorder = dtMeta.border || '#cbd5e1';

        const attendanceStatus = d.attendance?.label || d.attendanceStatus || '-';
        const isAutoLogout = Boolean(
          d.isAutoLogout ||
          d.record?.autoLogout ||
          d.record?.earlyType === '20시자동퇴근' ||
          attendanceStatus.includes('20시자동퇴근')
        );
        const isLate = Boolean(d.isLate || d.record?.lateType || attendanceStatus.includes('지각'));
        const isEarlyLeave = Boolean(
          d.isEarlyLeave ||
          d.record?.earlyType === '일찍퇴근' ||
          d.record?.dayType === 'early_leave' ||
          attendanceStatus.includes('일찍퇴근') ||
          attendanceStatus.includes('조퇴')
        );

        const isRemote = Boolean(
          d.isRemote ||
          d.remote?.isAlert ||
          d.record?.remoteDetected ||
          (d.remote?.label && d.remote.label.includes('원격접속'))
        );
        const remoteStatus = d.remote?.label || d.remoteStatus || (isRemote ? '⚠️ 원격접속' : '현장 직접접속 (정상)');

        const fullMemo =
          (d.memo && typeof d.memo.fullText === 'string' && d.memo.fullText !== '-')
            ? d.memo.fullText
            : d.fullMemo || '';
        const displayMemo =
          d.memo?.displayText ||
          (fullMemo.length > 18 ? `${fullMemo.slice(0, 18)}...` : fullMemo) ||
          '-';

        return {
          day: d.day,
          date: d.date || d.dateStr,
          dow: d.dow !== undefined ? d.dow : colIdx,
          dayType: d.dayType || d.record?.dayType || 'work',
          dtMeta: {
            ...dtMeta,
            bg: workTypeBg,
            color: workTypeColor,
            border: workTypeBorder,
          },
          workTypeLabel,
          attendanceStatus,
          isAutoLogout,
          isLate,
          isEarlyLeave,
          isRemote,
          remoteStatus,
          fullMemo,
          displayMemo,
          rawRecord: d.rawRecord || d.record,
        };
      });

      return {
        weekNumber,
        days,
      };
    });
  }, [year, activeMonthNum, activeMonthStat.dailyList, activeSheet]);

  // 당월 메모 및 사유 전문 목록
  const activeMonthMemos = useMemo(() => {
    if (!activeMonthStat.dailyList) return [];
    return activeMonthStat.dailyList
      .filter((d) => d.leaveReason || d.lateReason || d.earlyLeaveReason || d.memo || d.reason)
      .map((d) => {
        const full = [d.leaveReason, d.lateReason, d.earlyLeaveReason, d.memo, d.reason]
          .filter(Boolean)
          .join(' / ');
        const dtMeta = DAY_TYPE_MAP[d.dayType] || DAY_TYPE_MAP.work;
        return {
          date: d.date,
          day: d.day,
          dow: d.dow,
          workTypeLabel: dtMeta.label || '정상근무',
          dtMeta,
          fullMemo: full,
        };
      });
  }, [activeMonthStat.dailyList]);

  // 당월 상벌점 목록
  const activeMonthRewards = activeMonthStat.rewardPenaltyList || [];

  if (!annualSummary) {
    return (
      <div style={styles.loadingContainer}>
        <div style={styles.spinner} />
        <span style={styles.loadingText}>
          {year}년 {siteName} {workerName} 근무자의 연간 근태 보고서를 집계하는 중입니다...
        </span>
      </div>
    );
  }

  return (
    <div style={styles.rootContainer}>
      {/* 1. 상단 1줄 통합 컨트롤 바 (중복 버튼/잘리는 탭 제거, 드롭다운 타겟 선택 + 단일 엑셀 열기) */}
      <header style={styles.topControlBar}>
        <div style={styles.topBarLeft}>
          <span style={styles.reportBadge}>📑 연간 근태 보고서</span>
          <h2 style={styles.reportTitle}>
            {year}년 {siteName} · {workerName} ({position})
          </h2>

          {/* 연도 전환 버튼 */}
          {onChangeYear && (
            <div style={styles.yearSwitchGroup}>
              <button
                type="button"
                onClick={() => onChangeYear(year - 1)}
                style={styles.yearSwitchBtn}
                title="이전 연도"
              >
                ◀
              </button>
              <span style={styles.currentYearLabel}>{year}년</span>
              <button
                type="button"
                onClick={() => onChangeYear(year + 1)}
                style={styles.yearSwitchBtn}
                title="다음 연도"
              >
                ▶
              </button>
            </div>
          )}
        </div>

        {/* 우측: 화면 시트 선택 드롭다운 + 출력 타겟 드롭다운 + 단일 엑셀 열기 버튼 */}
        <div style={styles.topBarRight}>
          {/* 1) 화면 미리보기 시트 선택 드롭다운 */}
          <div style={styles.dropdownGroup}>
            <span style={styles.dropdownLabel}>화면 시트:</span>
            <select
              value={activeSheet === 'summary' ? 'summary' : String(activeSheet)}
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'summary') {
                  setActiveSheet('summary');
                } else {
                  const mNum = Number(val);
                  setActiveSheet(mNum);
                }
              }}
              style={styles.sheetSelectDropdown}
              aria-label="미리보기 시트 선택"
            >
              <option value="summary">📊 시트1: 연간통합보고서 (1~12월 종합)</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={String(m)}>
                  📅 시트{m + 1}: {m}월 상세 만능달력
                </option>
              ))}
            </select>
          </div>

          {/* 2) 엑셀 출력 타겟 선택 드롭다운 */}
          <div style={styles.dropdownGroup}>
            <span style={styles.dropdownLabel}>출력 대상:</span>
            <select
              value={exportScope}
              onChange={(e) => {
                const val = e.target.value;
                setExportScope(val);
                if (val === 'summary_only') {
                  setActiveSheet('summary');
                } else if (val.startsWith('month_')) {
                  setActiveSheet(Number(val.replace('month_', '')) || 1);
                }
              }}
              style={styles.exportScopeDropdown}
              aria-label="엑셀 출력 대상 선택"
            >
              <option value="full_13_sheets">📚 전체 13개 시트 (통합 + 1~12월 달력)</option>
              <option value="summary_only">📄 통합 요약 시트만 (시트1 단독)</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={`exp_${m}`} value={`month_${m}`}>
                  📅 {m}월 만능달력 시트만 (1시트)
                </option>
              ))}
            </select>
          </div>

          {/* 3) 단일 엑셀 열기 버튼 (저장 창 없이 엑셀로 바로 오픈) */}
          <button
            type="button"
            onClick={() => handleExportExcel(exportScope)}
            disabled={isExporting}
            style={{
              ...styles.excelDownloadBtn,
              opacity: isExporting ? 0.7 : 1,
              cursor: isExporting ? 'not-allowed' : 'pointer',
            }}
            title="선택한 출력 대상을 Microsoft Excel에서 바로 엽니다. (저장은 엑셀에서 직접 처리)"
          >
            {isExporting ? '⏳ 엑셀 여는 중...' : '📊 엑셀로 열기'}
          </button>
        </div>
      </header>

      {/* 3. 시트 1 미리보기: 연간 통합 근태 요약 (activeSheet === 'summary') */}
      {activeSheet === 'summary' && (
        <section style={styles.sheetContentSection}>
          {/* 9대 핵심 KPI 요약 카드 그리드 */}
          <div style={styles.kpiCardsGrid}>
            {/* 1. 실근무일 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#3b82f6' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>연간 실근무일</span>
                <span style={styles.kpiIcon}>💼</span>
              </div>
              <div style={styles.kpiCardValue}>{annualStatsTotals.workDays}일</div>
              <div style={styles.kpiCardSub}>정규 근무일 누적</div>
            </div>

            {/* 2. 정상출근 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#10b981' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>정상출근</span>
                <span style={styles.kpiIcon}>🟢</span>
              </div>
              <div style={{ ...styles.kpiCardValue, color: '#059669' }}>
                {annualStatsTotals.normalCheckInCount}회
              </div>
              <div style={styles.kpiCardSub}>정상 시각 내 출근</div>
            </div>

            {/* 3. 정상퇴근 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#10b981' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>정상퇴근</span>
                <span style={styles.kpiIcon}>🏁</span>
              </div>
              <div style={{ ...styles.kpiCardValue, color: '#059669' }}>
                {annualStatsTotals.normalCheckOutCount}회
              </div>
              <div style={styles.kpiCardSub}>정상 퇴근 시각 충족</div>
            </div>

            {/* 4. 20시 자동퇴근 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#f59e0b' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>20시 자동퇴근</span>
                <span style={styles.kpiIcon}>🌙</span>
              </div>
              <div style={{ ...styles.kpiCardValue, color: '#d97706' }}>
                {annualStatsTotals.autoLogoutCount}회
              </div>
              <div style={styles.kpiCardSub}>퇴근 미체크 시스템 처리</div>
            </div>

            {/* 5. 지각 / 조퇴 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#ef4444' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>지각 / 조퇴</span>
                <span style={styles.kpiIcon}>⏰</span>
              </div>
              <div style={{ ...styles.kpiCardValue, color: '#dc2626' }}>
                {annualStatsTotals.lateCount}회 / {annualStatsTotals.earlyCount}회
              </div>
              <div style={styles.kpiCardSub}>출퇴근 시간 미달 누적</div>
            </div>

            {/* 6. 정기휴무일 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#64748b' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>정상휴무 (정기)</span>
                <span style={styles.kpiIcon}>🏖️</span>
              </div>
              <div style={{ ...styles.kpiCardValue, color: '#475569' }}>
                {annualStatsTotals.regularOffDays}일
              </div>
              <div style={styles.kpiCardSub}>주말 및 정기 공휴일</div>
            </div>

            {/* 7. 무단결근 */}
            <div
              style={{
                ...styles.kpiCard,
                borderTopColor: annualStatsTotals.absentDays > 0 ? '#b91c1c' : '#94a3b8',
              }}
            >
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>무단결근</span>
                <span style={styles.kpiIcon}>🚨</span>
              </div>
              <div
                style={{
                  ...styles.kpiCardValue,
                  color: annualStatsTotals.absentDays > 0 ? '#b91c1c' : '#64748b',
                }}
              >
                {annualStatsTotals.absentDays}일
              </div>
              <div style={styles.kpiCardSub}>
                {annualStatsTotals.absentDays > 0 ? '⚠️ 결근 이력 확인' : '무단결근 없음'}
              </div>
            </div>

            {/* 8. 휴가사용 총계 */}
            <div style={{ ...styles.kpiCard, borderTopColor: '#8b5cf6' }}>
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>휴가사용 총계</span>
                <span style={styles.kpiIcon}>🌴</span>
              </div>
              <div style={{ ...styles.kpiCardValue, color: '#7c3aed' }}>
                {annualStatsTotals.totalLeaveDays}일
              </div>
              <div style={styles.kpiCardSub}>
                대체 {annualStatsTotals.subLeave} · 연차 {annualStatsTotals.annualLeave} · 월차 {annualStatsTotals.monthlyLeave} · 기타 {annualStatsTotals.specialLeave}
              </div>
            </div>

            {/* 9. 원격접속 감지 */}
            <div
              style={{
                ...styles.kpiCard,
                borderTopColor: annualStatsTotals.remoteDetectedCount > 0 ? '#ea580c' : '#10b981',
              }}
            >
              <div style={styles.kpiCardHeader}>
                <span style={styles.kpiCardTitle}>원격접속 감지</span>
                <span style={styles.kpiIcon}>💻</span>
              </div>
              <div
                style={{
                  ...styles.kpiCardValue,
                  color: annualStatsTotals.remoteDetectedCount > 0 ? '#ea580c' : '#059669',
                }}
              >
                {annualStatsTotals.remoteDetectedCount}회
              </div>
              <div style={styles.kpiCardSub}>
                {annualStatsTotals.remoteDetectedCount > 0 ? '⚠️ 규정 위반 주의' : '원격접속 없음 (정상)'}
              </div>
            </div>
          </div>

          {/* 1월 ~ 12월 월별 근태 요약 테이블 (엑셀 시트 1 매칭) */}
          <div style={styles.tableCard}>
            <div style={styles.tableCardHeader}>
              <div style={styles.tableHeaderTitle}>
                <span style={styles.tableHeaderIcon}>📋</span>
                <span style={styles.tableTitleText}>
                  {year}년 1월 ~ 12월 월별 근태 현황 및 고과 집계 내역
                </span>
                <span style={styles.tableSubHint}>
                  (행 또는 [달력상세] 클릭 시 해당 월 만능달력 시트로 바로 이동합니다.)
                </span>
              </div>
            </div>

            <div style={styles.tableScrollWrap}>
              <table style={styles.summaryTable}>
                <thead>
                  <tr style={styles.theadRow}>
                    <th style={styles.thCol}>월</th>
                    <th style={styles.thCol}>실근무일</th>
                    <th style={styles.thCol}>정상출근</th>
                    <th style={styles.thCol}>정상퇴근</th>
                    <th style={styles.thCol}>자동퇴근(20시)</th>
                    <th style={styles.thCol}>지각</th>
                    <th style={styles.thCol}>조퇴/일찍</th>
                    <th style={styles.thCol}>정상휴무</th>
                    <th style={styles.thCol}>무단결근</th>
                    <th style={styles.thCol}>휴가계</th>
                    <th style={styles.thCol}>대체휴무</th>
                    <th style={styles.thCol}>연차</th>
                    <th style={styles.thCol}>월차</th>
                    <th style={styles.thCol}>경조/병가/공가</th>
                    <th style={styles.thCol}>원격접속</th>
                    <th style={styles.thCol}>근태감점</th>
                    <th style={styles.thCol}>상벌점</th>
                    <th style={styles.thCol}>고과점수</th>
                    <th style={styles.thCol}>등급</th>
                    <th style={styles.thCol}>달력상세</th>
                  </tr>
                </thead>
                <tbody>
                  {computedMonthlyStats.map((mStat) => {
                    return (
                      <tr
                        key={mStat.month}
                        onClick={() => setActiveSheet(mStat.month)}
                        style={styles.tbodyRow}
                      >
                        {/* 1. 월 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 700 }}>
                          <span style={styles.monthPill}>{mStat.month}월</span>
                        </td>
                        {/* 2. 실근무일 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 600 }}>
                          {mStat.workDays}일
                        </td>
                        {/* 3. 정상출근 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#059669' }}>
                          {mStat.normalCheckInCount}회
                        </td>
                        {/* 4. 정상퇴근 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#059669' }}>
                          {mStat.normalCheckOutCount}회
                        </td>
                        {/* 5. 자동퇴근(20시) */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color: mStat.autoLogoutCount > 0 ? '#ea580c' : '#64748b',
                            fontWeight: mStat.autoLogoutCount > 0 ? 700 : 400,
                          }}
                        >
                          {mStat.autoLogoutCount}회
                        </td>
                        {/* 6. 지각 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color: mStat.lateCount > 0 ? '#dc2626' : '#64748b',
                            fontWeight: mStat.lateCount > 0 ? 700 : 400,
                          }}
                        >
                          {mStat.lateCount}회
                        </td>
                        {/* 7. 조퇴/일찍퇴근 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color: mStat.earlyCount > 0 ? '#e11d48' : '#64748b',
                          }}
                        >
                          {mStat.earlyCount}회
                        </td>
                        {/* 8. 정상휴무 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#64748b' }}>
                          {mStat.regularOffDays}일
                        </td>
                        {/* 9. 무단결근 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color: mStat.absentDays > 0 ? '#b91c1c' : '#94a3b8',
                            fontWeight: mStat.absentDays > 0 ? 800 : 400,
                          }}
                        >
                          {mStat.absentDays > 0 ? `${mStat.absentDays}일` : '-'}
                        </td>
                        {/* 10. 휴가사용(계) */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 600 }}>
                          {mStat.totalLeaveDays > 0 ? `${mStat.totalLeaveDays}일` : '-'}
                        </td>
                        {/* 11. 대체휴무 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#0e7490' }}>
                          {mStat.subLeave > 0 ? `${mStat.subLeave}일` : '-'}
                        </td>
                        {/* 12. 연차 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#4338ca' }}>
                          {mStat.annualLeave > 0 ? `${mStat.annualLeave}일` : '-'}
                        </td>
                        {/* 13. 월차 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#1d4ed8' }}>
                          {mStat.monthlyLeave > 0 ? `${mStat.monthlyLeave}일` : '-'}
                        </td>
                        {/* 14. 경조/병가/공가 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center', color: '#7e22ce' }}>
                          {mStat.specialLeave > 0 ? `${mStat.specialLeave}일` : '-'}
                        </td>
                        {/* 15. 원격접속 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color: mStat.remoteDetectedCount > 0 ? '#ea580c' : '#94a3b8',
                            fontWeight: mStat.remoteDetectedCount > 0 ? 800 : 400,
                          }}
                        >
                          {mStat.remoteDetectedCount > 0 ? (
                            <span style={styles.remoteWarnBadge}>
                              ⚠️ {mStat.remoteDetectedCount}회
                            </span>
                          ) : (
                            '0'
                          )}
                        </td>
                        {/* 16. 근태감점 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color: mStat.finalAttendancePenalty < 0 ? '#dc2626' : '#64748b',
                            fontWeight: mStat.finalAttendancePenalty < 0 ? 700 : 400,
                          }}
                        >
                          {mStat.finalAttendancePenalty !== 0 ? `${mStat.finalAttendancePenalty}점` : '0'}
                        </td>
                        {/* 17. 상벌점 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            color:
                              mStat.netRewardPenalty > 0
                                ? '#059669'
                                : mStat.netRewardPenalty < 0
                                  ? '#dc2626'
                                  : '#64748b',
                            fontWeight: mStat.netRewardPenalty !== 0 ? 700 : 400,
                          }}
                        >
                          {mStat.netRewardPenalty > 0
                            ? `+${mStat.netRewardPenalty}점`
                            : mStat.netRewardPenalty < 0
                              ? `${mStat.netRewardPenalty}점`
                              : '0'}
                        </td>
                        {/* 18. 고과점수 */}
                        <td
                          style={{
                            ...styles.tdCol,
                            textAlign: 'center',
                            fontWeight: 800,
                            color: '#0f172a',
                          }}
                        >
                          {mStat.finalPercentage.toFixed(1)}%
                        </td>
                        {/* 19. 등급 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center' }}>
                          <span
                            style={{
                              ...styles.gradePill,
                              backgroundColor: mStat.gradeInfo?.bg || '#eff6ff',
                              color: mStat.gradeInfo?.color || '#1d4ed8',
                              borderColor: mStat.gradeInfo?.border || '#bfdbfe',
                            }}
                          >
                            {mStat.grade}
                          </span>
                        </td>
                        {/* 20. 달력상세 */}
                        <td style={{ ...styles.tdCol, textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveSheet(mStat.month);
                            }}
                            style={styles.viewMonthBtn}
                            title={`${mStat.month}월 만능달력 시트 미리보기`}
                          >
                            📅 {mStat.month}월 달력 ↗
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr style={styles.tfootRow}>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      연간 종합
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.workDays}일
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800, color: '#059669' }}>
                      {annualStatsTotals.normalCheckInCount}회
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800, color: '#059669' }}>
                      {annualStatsTotals.normalCheckOutCount}회
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800, color: '#ea580c' }}>
                      {annualStatsTotals.autoLogoutCount}회
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800, color: '#dc2626' }}>
                      {annualStatsTotals.lateCount}회
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.earlyCount}회
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.regularOffDays}일
                    </td>
                    <td
                      style={{
                        ...styles.tdCol,
                        textAlign: 'center',
                        fontWeight: 800,
                        color: annualStatsTotals.absentDays > 0 ? '#b91c1c' : '#64748b',
                      }}
                    >
                      {annualStatsTotals.absentDays > 0 ? `${annualStatsTotals.absentDays}일` : '-'}
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.totalLeaveDays}일
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.subLeave}일
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.annualLeave}일
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.monthlyLeave}일
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      {annualStatsTotals.specialLeave}일
                    </td>
                    <td
                      style={{
                        ...styles.tdCol,
                        textAlign: 'center',
                        fontWeight: 800,
                        color: annualStatsTotals.remoteDetectedCount > 0 ? '#ea580c' : '#64748b',
                      }}
                    >
                      {annualStatsTotals.remoteDetectedCount > 0
                        ? `⚠️ ${annualStatsTotals.remoteDetectedCount}회`
                        : '0'}
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800, color: '#dc2626' }}>
                      {annualStatsTotals.finalAttendancePenalty}점
                    </td>
                    <td
                      style={{
                        ...styles.tdCol,
                        textAlign: 'center',
                        fontWeight: 800,
                        color:
                          annualStatsTotals.netRewardPenalty >= 0 ? '#059669' : '#dc2626',
                      }}
                    >
                      {annualStatsTotals.netRewardPenalty >= 0
                        ? `+${annualStatsTotals.netRewardPenalty}점`
                        : `${annualStatsTotals.netRewardPenalty}점`}
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800, color: '#1d4ed8' }}>
                      {annualStatsTotals.avgScore.toFixed(1)}점
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', fontWeight: 800 }}>
                      <span
                        style={{
                          ...styles.gradePill,
                          backgroundColor: annualStatsTotals.gradeInfo?.bg || '#eff6ff',
                          color: annualStatsTotals.gradeInfo?.color || '#1d4ed8',
                          borderColor: annualStatsTotals.gradeInfo?.border || '#bfdbfe',
                        }}
                      >
                        {annualStatsTotals.grade}
                      </span>
                    </td>
                    <td style={{ ...styles.tdCol, textAlign: 'center', color: '#94a3b8' }}>-</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* 4. 시트 2~13 미리보기: 월별 만능달력 상세 (activeSheet === 1..12) */}
      {typeof activeSheet === 'number' && (
        <section style={styles.sheetContentSection}>
          {/* 달력 상단 네비게이션 및 월별 카운터 칩 바 */}
          <div style={styles.monthCalendarHeaderBar}>
            <div style={styles.monthNavLeft}>
              <button
                type="button"
                onClick={() => setActiveSheet(activeMonthNum === 1 ? 12 : activeMonthNum - 1)}
                style={styles.monthNavBtn}
                title="이전 달 만능달력 보기"
              >
                ◀ {activeMonthNum === 1 ? 12 : activeMonthNum - 1}월
              </button>
              <h3 style={styles.monthCalendarTitle}>
                📅 {year}년 {activeMonthNum}월 일별 근태 상세 만능달력
              </h3>
              <button
                type="button"
                onClick={() => setActiveSheet(activeMonthNum === 12 ? 1 : activeMonthNum + 1)}
                style={styles.monthNavBtn}
                title="다음 달 만능달력 보기"
              >
                {activeMonthNum === 12 ? 1 : activeMonthNum + 1}월 ▶
              </button>
              <button
                type="button"
                onClick={() => setActiveSheet('summary')}
                style={styles.backToSummaryBtn}
                title="시트1 연간통합보고서 화면으로 복귀"
              >
                📊 시트1 연간요약으로 ↗
              </button>
            </div>

            {/* 당월 핵심 카운터 칩 목록 (가로 배치) */}
            <div style={styles.monthChipsWrap}>
              <span style={styles.monthChip}>
                실근무 <strong>{activeMonthStat.workDays}일</strong>
              </span>
              <span style={{ ...styles.monthChip, color: '#059669' }}>
                정상출근 <strong>{activeMonthStat.normalCheckInCount}회</strong>
              </span>
              <span style={{ ...styles.monthChip, color: '#059669' }}>
                정상퇴근 <strong>{activeMonthStat.normalCheckOutCount}회</strong>
              </span>
              <span style={{ ...styles.monthChip, color: '#ea580c' }}>
                자동퇴근 <strong>{activeMonthStat.autoLogoutCount}회</strong>
              </span>
              <span style={{ ...styles.monthChip, color: '#dc2626' }}>
                지각 <strong>{activeMonthStat.lateCount}회</strong>
              </span>
              <span style={{ ...styles.monthChip, color: '#e11d48' }}>
                조퇴 <strong>{activeMonthStat.earlyCount}회</strong>
              </span>
              <span style={styles.monthChip}>
                휴무 <strong>{activeMonthStat.regularOffDays}일</strong>
              </span>
              <span
                style={{
                  ...styles.monthChip,
                  color: activeMonthStat.absentDays > 0 ? '#b91c1c' : '#64748b',
                }}
              >
                결근 <strong>{activeMonthStat.absentDays}일</strong>
              </span>
              <span style={{ ...styles.monthChip, color: '#7c3aed' }}>
                휴가 <strong>{activeMonthStat.totalLeaveDays}일</strong>
              </span>
              <span
                style={{
                  ...styles.monthChip,
                  color: activeMonthStat.remoteDetectedCount > 0 ? '#ea580c' : '#64748b',
                  fontWeight: activeMonthStat.remoteDetectedCount > 0 ? 800 : 500,
                }}
              >
                원격 <strong>{activeMonthStat.remoteDetectedCount}회</strong>
              </span>
            </div>
          </div>

          {/* 엑셀 스타일 만능달력 테이블 (8열: 주차/항목 + 일~토) */}
          <div style={styles.calendarTableCard}>
            <div style={styles.calendarTableWrap}>
              <table style={styles.universalCalendarTable}>
                <thead>
                  <tr style={styles.calHeaderRow}>
                    <th style={{ ...styles.calTh, width: '11%' }}>주차 / 항목</th>
                    {CALENDAR_DOW_HEADERS.map((h) => (
                      <th
                        key={h.dow}
                        style={{
                          ...styles.calTh,
                          width: '12.7%',
                          color: h.color,
                        }}
                      >
                        {h.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {activeMonthWeeks.map((week) => {
                    return (
                      <React.Fragment key={`week_${week.weekNumber}`}>
                        {/* [헤더 행] 일자 번호 행 */}
                        <tr style={styles.weekDateRow}>
                          <td style={styles.weekNumberCell}>
                            제 {week.weekNumber} 주차
                          </td>
                          {week.days.map((d, colIdx) => {
                            if (!d) {
                              return (
                                <td key={`w${week.weekNumber}_empty_head_${colIdx}`} style={styles.emptyDayCell}>
                                  -
                                </td>
                              );
                            }
                            const isSun = d.dow === 0;
                            const isSat = d.dow === 6;
                            return (
                              <td
                                key={`w${week.weekNumber}_head_${d.date}`}
                                style={{
                                  ...styles.dayNumberCell,
                                  color: isSun ? '#dc2626' : isSat ? '#2563eb' : '#0f172a',
                                }}
                              >
                                {d.day}일 ({CALENDAR_DOW_HEADERS[d.dow]?.label?.split(' ')[0]})
                              </td>
                            );
                          })}
                        </tr>

                        {/* [첫째 행] ① 근무구분 */}
                        <tr style={styles.calDataRow}>
                          <td style={styles.rowLabelCell}>
                            <span style={styles.rowLabelBadgeBlue}>① 근무구분</span>
                          </td>
                          {week.days.map((d, colIdx) => {
                            if (!d) {
                              return (
                                <td key={`w${week.weekNumber}_empty_r1_${colIdx}`} style={styles.emptyDayCell} />
                              );
                            }
                            return (
                              <td key={`w${week.weekNumber}_r1_${d.date}`} style={styles.calDataCell}>
                                <span
                                  style={{
                                    ...styles.workTypePill,
                                    backgroundColor: d.dtMeta?.bg || '#f1f5f9',
                                    color: d.dtMeta?.color || '#334155',
                                    borderColor: d.dtMeta?.border || '#cbd5e1',
                                  }}
                                >
                                  {d.workTypeLabel}
                                </span>
                              </td>
                            );
                          })}
                        </tr>

                        {/* [둘째 행] ② 출퇴근현황 */}
                        <tr style={styles.calDataRow}>
                          <td style={styles.rowLabelCell}>
                            <span style={styles.rowLabelBadgeGreen}>② 출퇴근현황</span>
                          </td>
                          {week.days.map((d, colIdx) => {
                            if (!d) {
                              return (
                                <td key={`w${week.weekNumber}_empty_r2_${colIdx}`} style={styles.emptyDayCell} />
                              );
                            }
                            return (
                              <td key={`w${week.weekNumber}_r2_${d.date}`} style={styles.calDataCell}>
                                <div
                                  style={{
                                    ...styles.statusText,
                                    color: d.isAutoLogout
                                      ? '#ea580c'
                                      : d.isLate
                                        ? '#d97706'
                                        : d.isEarlyLeave
                                          ? '#e11d48'
                                          : d.dayType === 'regular_off'
                                            ? '#94a3b8'
                                            : '#0f172a',
                                    fontWeight: d.isAutoLogout || d.isLate ? 700 : 500,
                                  }}
                                  title={d.attendanceStatus}
                                >
                                  {d.attendanceStatus}
                                </div>
                              </td>
                            );
                          })}
                        </tr>

                        {/* [셋째 행] ③ 원격접속여부 */}
                        <tr style={styles.calDataRow}>
                          <td style={styles.rowLabelCell}>
                            <span style={styles.rowLabelBadgePurple}>③ 원격접속여부</span>
                          </td>
                          {week.days.map((d, colIdx) => {
                            if (!d) {
                              return (
                                <td key={`w${week.weekNumber}_empty_r3_${colIdx}`} style={styles.emptyDayCell} />
                              );
                            }
                            return (
                              <td key={`w${week.weekNumber}_r3_${d.date}`} style={styles.calDataCell}>
                                {d.isRemote ? (
                                  <span style={styles.remoteWarnChip} title={d.remoteStatus}>
                                    {d.remoteStatus}
                                  </span>
                                ) : (
                                  <span
                                    style={{
                                      ...styles.normalRemoteText,
                                      color: d.remoteStatus === '-' ? '#cbd5e1' : '#059669',
                                    }}
                                  >
                                    {d.remoteStatus}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>

                        {/* [넷째 행] ④ 메모/사유 */}
                        <tr style={{ ...styles.calDataRow, borderBottom: '2px solid #cbd5e1' }}>
                          <td style={styles.rowLabelCell}>
                            <span style={styles.rowLabelBadgeAmber}>④ 메모/사유</span>
                          </td>
                          {week.days.map((d, colIdx) => {
                            if (!d) {
                              return (
                                <td key={`w${week.weekNumber}_empty_r4_${colIdx}`} style={styles.emptyDayCell} />
                              );
                            }
                            return (
                              <td key={`w${week.weekNumber}_r4_${d.date}`} style={styles.calDataCell}>
                                <div
                                  style={{
                                    ...styles.memoTextWrap,
                                    color: d.fullMemo ? '#0f172a' : '#cbd5e1',
                                    fontWeight: d.fullMemo ? 600 : 400,
                                  }}
                                  title={d.fullMemo || '특이사항 메모 없음'}
                                >
                                  {d.displayMemo}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 달력 하단 2단 구성: 당월 메모·사유 전문 (좌) + 당월 상벌점 목록 (우) */}
          <div style={styles.bottomDetailGrid}>
            {/* 좌측: 당월 메모 및 사유 전문 */}
            <div style={styles.detailCard}>
              <div style={styles.detailCardHeader}>
                <span style={styles.detailHeaderIcon}>📝</span>
                <span style={styles.detailHeaderTitle}>
                  {activeMonthNum}월 일자별 메모 및 사유 전문 ({activeMonthMemos.length}건)
                </span>
              </div>
              <div style={styles.detailListWrap}>
                {activeMonthMemos.length === 0 ? (
                  <div style={styles.emptyDetailText}>
                    해당 월에 기록된 쉬게 된 사유, 지각·조퇴 사유 또는 특이사항 메모가 없습니다.
                  </div>
                ) : (
                  <table style={styles.miniDetailTable}>
                    <thead>
                      <tr>
                        <th style={{ ...styles.miniTh, width: '22%' }}>일자</th>
                        <th style={{ ...styles.miniTh, width: '23%' }}>근무구분</th>
                        <th style={styles.miniTh}>사유 및 특이사항 전문</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeMonthMemos.map((mItem) => (
                        <tr key={mItem.date} style={styles.miniTr}>
                          <td style={{ ...styles.miniTd, textAlign: 'center', fontWeight: 700 }}>
                            {mItem.day}일 ({CALENDAR_DOW_HEADERS[mItem.dow]?.label?.split(' ')[0]})
                          </td>
                          <td style={{ ...styles.miniTd, textAlign: 'center' }}>
                            <span
                              style={{
                                ...styles.workTypePill,
                                backgroundColor: mItem.dtMeta.bg,
                                color: mItem.dtMeta.color,
                                borderColor: mItem.dtMeta.border,
                              }}
                            >
                              {mItem.workTypeLabel}
                            </span>
                          </td>
                          <td style={{ ...styles.miniTd, color: '#0f172a', whiteSpace: 'normal', lineHeight: 1.4 }}>
                            {mItem.fullMemo}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* 우측: 당월 포상 및 감점(상벌점) 목록 */}
            <div style={styles.detailCard}>
              <div style={styles.detailCardHeader}>
                <span style={styles.detailHeaderIcon}>⚖️</span>
                <span style={styles.detailHeaderTitle}>
                  {activeMonthNum}월 포상 및 감점 (상벌점) 내역 ({activeMonthRewards.length}건)
                </span>
              </div>
              <div style={styles.detailListWrap}>
                {activeMonthRewards.length === 0 ? (
                  <div style={styles.emptyDetailText}>
                    해당 월에 등록된 관리자 포상 또는 징계/감점 내역이 없습니다.
                  </div>
                ) : (
                  <table style={styles.miniDetailTable}>
                    <thead>
                      <tr>
                        <th style={{ ...styles.miniTh, width: '22%' }}>일자</th>
                        <th style={{ ...styles.miniTh, width: '22%' }}>구분/점수</th>
                        <th style={{ ...styles.miniTh, width: '26%' }}>항목명</th>
                        <th style={styles.miniTh}>상세 사유</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeMonthRewards.map((rItem, rIdx) => {
                        const isReward = Number(rItem.points) >= 0;
                        return (
                          <tr key={rItem.id || rIdx} style={styles.miniTr}>
                            <td style={{ ...styles.miniTd, textAlign: 'center', fontWeight: 600 }}>
                              {rItem.date || `${activeMonthNum}월`}
                            </td>
                            <td style={{ ...styles.miniTd, textAlign: 'center' }}>
                              <span
                                style={{
                                  ...styles.rewardPill,
                                  backgroundColor: isReward ? '#dcfce7' : '#fee2e2',
                                  color: isReward ? '#15803d' : '#b91c1c',
                                  borderColor: isReward ? '#86efac' : '#fca5a5',
                                }}
                              >
                                {isReward ? `+${rItem.points}점` : `${rItem.points}점`}
                              </span>
                            </td>
                            <td style={{ ...styles.miniTd, fontWeight: 700, color: '#0f172a' }}>
                              {rItem.title}
                            </td>
                            <td style={{ ...styles.miniTd, color: '#475569', whiteSpace: 'normal', lineHeight: 1.4 }}>
                              {rItem.reason || '-'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * 💅 UI 스타일 정의
 */
const styles = {
  rootContainer: {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    overflowY: 'auto',
    paddingRight: '4px',
    boxSizing: 'border-box',
    backgroundColor: '#f8fafc',
  },
  loadingContainer: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    minHeight: '300px',
    gap: '12px',
    color: '#64748b',
    fontSize: '14px',
  },
  spinner: {
    width: '32px',
    height: '32px',
    border: '3px solid #cbd5e1',
    borderTopColor: '#2563eb',
    borderRadius: '50%',
    animation: 'spin 1s linear infinite',
  },
  loadingText: {
    fontWeight: 600,
  },

  /* 1. 상단 1줄 액션 및 엑셀 출력 컨트롤 바 */
  topControlBar: {
    backgroundColor: '#ffffff',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    padding: '8px 12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px',
    flexWrap: 'wrap',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
    flexShrink: 0,
  },
  topBarLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'nowrap',
  },
  reportBadge: {
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    padding: '3px 8px',
    borderRadius: '6px',
    fontSize: '11px',
    fontWeight: 800,
    border: '1px solid #bfdbfe',
    whiteSpace: 'nowrap',
  },
  reportTitle: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 800,
    color: '#0f172a',
    whiteSpace: 'nowrap',
  },
  yearSwitchGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '2px',
    backgroundColor: '#f1f5f9',
    padding: '2px 4px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
  },
  yearSwitchBtn: {
    background: 'none',
    border: 'none',
    fontSize: '11px',
    fontWeight: 700,
    color: '#334155',
    cursor: 'pointer',
    padding: '2px 5px',
    borderRadius: '4px',
  },
  currentYearLabel: {
    fontSize: '12px',
    fontWeight: 800,
    color: '#0f172a',
    padding: '0 4px',
  },
  topBarRight: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
    marginLeft: 'auto',
  },
  dropdownGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    backgroundColor: '#f8fafc',
    padding: '3px 6px',
    borderRadius: '7px',
    border: '1px solid #cbd5e1',
  },
  dropdownLabel: {
    fontSize: '11.5px',
    fontWeight: 700,
    color: '#475569',
    whiteSpace: 'nowrap',
  },
  sheetSelectDropdown: {
    padding: '4px 8px',
    borderRadius: '5px',
    border: '1px solid #93c5fd',
    backgroundColor: '#eff6ff',
    color: '#1e3a8a',
    fontSize: '12px',
    fontWeight: 800,
    cursor: 'pointer',
    outline: 'none',
  },
  exportScopeDropdown: {
    padding: '4px 8px',
    borderRadius: '5px',
    border: '1px solid #86efac',
    backgroundColor: '#f0fdf4',
    color: '#14532d',
    fontSize: '12px',
    fontWeight: 800,
    cursor: 'pointer',
    outline: 'none',
  },
  excelDownloadBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '7px 14px',
    backgroundColor: '#059669',
    color: '#ffffff',
    border: 'none',
    borderRadius: '7px',
    fontSize: '12.5px',
    fontWeight: 800,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    boxShadow: '0 1px 3px rgba(5, 150, 105, 0.25)',
    transition: 'background-color 0.15s ease',
  },

  /* 3. 시트 본문 공통 섹션 */
  sheetContentSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    minHeight: 0,
  },

  /* 9대 KPI 그리드 (1줄 9열 배치) */
  kpiCardsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(9, minmax(0, 1fr))',
    gap: '6px',
  },
  kpiCard: {
    backgroundColor: '#ffffff',
    borderRadius: '8px',
    border: '1px solid #e2e8f0',
    borderTop: '3px solid #3b82f6',
    padding: '7px 8px',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.03)',
  },
  kpiCardHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  kpiCardTitle: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#64748b',
  },
  kpiIcon: {
    fontSize: '12px',
  },
  kpiCardValue: {
    fontSize: '17px',
    fontWeight: 900,
    color: '#0f172a',
    letterSpacing: '-0.3px',
  },
  kpiCardSub: {
    fontSize: '10.5px',
    color: '#94a3b8',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },

  /* 시트 1 테이블 카드 */
  tableCard: {
    backgroundColor: '#ffffff',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04)',
  },
  tableCardHeader: {
    padding: '10px 14px',
    borderBottom: '1px solid #e2e8f0',
    backgroundColor: '#fafbfc',
  },
  tableHeaderTitle: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  tableHeaderIcon: {
    fontSize: '14px',
  },
  tableTitleText: {
    fontSize: '13.5px',
    fontWeight: 800,
    color: '#0f172a',
  },
  tableSubHint: {
    fontSize: '11.5px',
    color: '#64748b',
  },
  tableScrollWrap: {
    overflowX: 'auto',
    width: '100%',
  },
  summaryTable: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '12px',
    minWidth: '1200px',
  },
  theadRow: {
    backgroundColor: '#f1f5f9',
    borderBottom: '1.5px solid #cbd5e1',
  },
  thCol: {
    padding: '8px 6px',
    fontSize: '11.5px',
    fontWeight: 800,
    color: '#334155',
    textAlign: 'center',
    borderRight: '1px solid #e2e8f0',
    whiteSpace: 'nowrap',
  },
  tbodyRow: {
    borderBottom: '1px solid #f1f5f9',
    cursor: 'pointer',
    transition: 'background-color 0.12s ease',
  },
  tdCol: {
    padding: '8px 6px',
    fontSize: '12px',
    color: '#1e293b',
    borderRight: '1px solid #f1f5f9',
    verticalAlign: 'middle',
  },
  monthPill: {
    display: 'inline-block',
    padding: '2px 8px',
    backgroundColor: '#eff6ff',
    color: '#1e40af',
    borderRadius: '4px',
    fontWeight: 800,
    fontSize: '11.5px',
    border: '1px solid #bfdbfe',
  },
  gradePill: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '999px',
    fontWeight: 800,
    fontSize: '11px',
    border: '1px solid',
  },
  remoteWarnBadge: {
    backgroundColor: '#fef2f2',
    color: '#b91c1c',
    padding: '2px 6px',
    borderRadius: '4px',
    fontWeight: 800,
    fontSize: '11px',
    border: '1px solid #fca5a5',
  },
  viewMonthBtn: {
    padding: '3px 8px',
    backgroundColor: '#eff6ff',
    color: '#2563eb',
    border: '1px solid #93c5fd',
    borderRadius: '5px',
    fontSize: '11px',
    fontWeight: 700,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  tfootRow: {
    backgroundColor: '#f8fafc',
    borderTop: '2px solid #cbd5e1',
    borderBottom: '2px solid #cbd5e1',
  },

  /* 4. 만능달력 시트 (activeSheet === 1..12) */
  monthCalendarHeaderBar: {
    backgroundColor: '#ffffff',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    padding: '10px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
  },
  monthNavLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  monthNavBtn: {
    padding: '4px 10px',
    backgroundColor: '#f1f5f9',
    color: '#1e293b',
    border: '1px solid #cbd5e1',
    borderRadius: '6px',
    fontSize: '12px',
    fontWeight: 700,
    cursor: 'pointer',
  },
  monthCalendarTitle: {
    margin: 0,
    fontSize: '14.5px',
    fontWeight: 800,
    color: '#0f172a',
  },
  backToSummaryBtn: {
    marginLeft: 'auto',
    padding: '4px 10px',
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    border: '1px solid #bfdbfe',
    borderRadius: '6px',
    fontSize: '12px',
    fontWeight: 700,
    cursor: 'pointer',
  },
  monthChipsWrap: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
    paddingTop: '4px',
    borderTop: '1px solid #f1f5f9',
  },
  monthChip: {
    fontSize: '11.5px',
    color: '#475569',
    backgroundColor: '#f8fafc',
    border: '1px solid #e2e8f0',
    padding: '2px 8px',
    borderRadius: '4px',
  },

  /* 만능달력 테이블 */
  calendarTableCard: {
    backgroundColor: '#ffffff',
    borderRadius: '10px',
    border: '1px solid #cbd5e1',
    overflow: 'hidden',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.05)',
  },
  calendarTableWrap: {
    overflowX: 'auto',
    width: '100%',
  },
  universalCalendarTable: {
    width: '100%',
    borderCollapse: 'collapse',
    tableLayout: 'fixed',
    minWidth: '950px',
  },
  calHeaderRow: {
    backgroundColor: '#f1f5f9',
    borderBottom: '2px solid #cbd5e1',
  },
  calTh: {
    padding: '8px 4px',
    fontSize: '12px',
    fontWeight: 800,
    textAlign: 'center',
    borderRight: '1px solid #e2e8f0',
  },
  weekDateRow: {
    backgroundColor: '#f8fafc',
    borderTop: '2px solid #cbd5e1',
    borderBottom: '1px solid #e2e8f0',
  },
  weekNumberCell: {
    padding: '6px 4px',
    textAlign: 'center',
    fontWeight: 800,
    fontSize: '12px',
    color: '#1e3a8a',
    backgroundColor: '#eff6ff',
    borderRight: '1px solid #cbd5e1',
  },
  dayNumberCell: {
    padding: '6px 4px',
    textAlign: 'center',
    fontWeight: 800,
    fontSize: '12.5px',
    borderRight: '1px solid #e2e8f0',
  },
  emptyDayCell: {
    padding: '6px 4px',
    textAlign: 'center',
    color: '#cbd5e1',
    fontSize: '11px',
    backgroundColor: '#fafbfc',
    borderRight: '1px solid #e2e8f0',
  },
  calDataRow: {
    borderBottom: '1px solid #f1f5f9',
  },
  rowLabelCell: {
    padding: '4px',
    textAlign: 'center',
    backgroundColor: '#f8fafc',
    borderRight: '1px solid #cbd5e1',
    verticalAlign: 'middle',
  },
  rowLabelBadgeBlue: {
    display: 'inline-block',
    padding: '2px 5px',
    fontSize: '10.5px',
    fontWeight: 700,
    color: '#1d4ed8',
    backgroundColor: '#eff6ff',
    borderRadius: '4px',
    border: '1px solid #dbeafe',
  },
  rowLabelBadgeGreen: {
    display: 'inline-block',
    padding: '2px 5px',
    fontSize: '10.5px',
    fontWeight: 700,
    color: '#15803d',
    backgroundColor: '#f0fdf4',
    borderRadius: '4px',
    border: '1px solid #dcfce7',
  },
  rowLabelBadgePurple: {
    display: 'inline-block',
    padding: '2px 5px',
    fontSize: '10.5px',
    fontWeight: 700,
    color: '#7e22ce',
    backgroundColor: '#faf5ff',
    borderRadius: '4px',
    border: '1px solid #f3e8ff',
  },
  rowLabelBadgeAmber: {
    display: 'inline-block',
    padding: '2px 5px',
    fontSize: '10.5px',
    fontWeight: 700,
    color: '#b45309',
    backgroundColor: '#fffbeb',
    borderRadius: '4px',
    border: '1px solid #fef3c7',
  },
  calDataCell: {
    padding: '5px 4px',
    textAlign: 'center',
    borderRight: '1px solid #f1f5f9',
    verticalAlign: 'middle',
  },
  workTypePill: {
    display: 'inline-block',
    padding: '2px 6px',
    borderRadius: '4px',
    fontSize: '11px',
    fontWeight: 700,
    border: '1px solid',
    whiteSpace: 'nowrap',
  },
  statusText: {
    fontSize: '11px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    maxWidth: '130px',
    margin: '0 auto',
  },
  remoteWarnChip: {
    display: 'inline-block',
    padding: '1px 5px',
    borderRadius: '4px',
    fontSize: '10.5px',
    fontWeight: 800,
    color: '#b91c1c',
    backgroundColor: '#fef2f2',
    border: '1px solid #fca5a5',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    maxWidth: '130px',
  },
  normalRemoteText: {
    fontSize: '11px',
    whiteSpace: 'nowrap',
  },
  memoTextWrap: {
    fontSize: '11px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    maxWidth: '130px',
    margin: '0 auto',
    cursor: 'help',
  },

  /* 하단 메모·상벌점 2단 그리드 */
  bottomDetailGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))',
    gap: '10px',
  },
  detailCard: {
    backgroundColor: '#ffffff',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.03)',
  },
  detailCardHeader: {
    padding: '8px 12px',
    backgroundColor: '#fafbfc',
    borderBottom: '1px solid #e2e8f0',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  detailHeaderIcon: {
    fontSize: '13px',
  },
  detailHeaderTitle: {
    fontSize: '12.5px',
    fontWeight: 800,
    color: '#0f172a',
  },
  detailListWrap: {
    padding: '8px 10px',
    maxHeight: '260px',
    overflowY: 'auto',
  },
  emptyDetailText: {
    padding: '16px',
    textAlign: 'center',
    color: '#94a3b8',
    fontSize: '12px',
  },
  miniDetailTable: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '11.5px',
  },
  miniTh: {
    padding: '5px 6px',
    backgroundColor: '#f1f5f9',
    color: '#334155',
    fontWeight: 700,
    textAlign: 'left',
    borderBottom: '1px solid #cbd5e1',
  },
  miniTr: {
    borderBottom: '1px solid #f1f5f9',
  },
  miniTd: {
    padding: '6px 6px',
    verticalAlign: 'middle',
  },
  rewardPill: {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: '4px',
    fontSize: '11px',
    fontWeight: 800,
    border: '1px solid',
  },
};
