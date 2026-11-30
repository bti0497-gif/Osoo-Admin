/**
 * hrAnnualService.js
 * - 1월~12월 연간 근태 및 인사고과 데이터 집계 서비스
 * - 연간 평균 점수, 종합 등급, 누적 순위 산출
 * - 연간 상벌점 타임라인 및 연봉협상 의견 영속화 관리
 */

import {
  DAY_TYPE_MAP,
  getGradeInfo,
  createEmptyWorkerMonthlyRecord,
  getTodayKST,
} from '../constants/hrEvaluationConstants';
import {
  ANNUAL_EVAL_STORAGE_PREFIX,
  getDefaultSalaryRecommendation,
  getDefaultAnnualComment,
} from '../constants/hrAnnualConstants';

const STORAGE_KEY_PREFIX = 'osoo_hr_real_v3_clean';


/**
 * 단일 근무자의 월간 기록으로부터 정량 근태 요약 및 인사고과 점수를 계산합니다.
 */
export function calculateWorkerMonthlySummary(worker, workerRecord, scoringSettings = null) {
  const dailyList = Object.values(workerRecord?.dailyRecords || {}).sort((a, b) => a.day - b.day);
  const rewardPenaltyList = workerRecord?.rewardPenaltyList || [];

  let workDays = 0;
  let regularOffDays = 0;
  let totalLeaveDays = 0;
  const leaveBreakdown = {
    monthly_leave: 0,
    annual_leave: 0,
    sub_leave: 0,
    family_leave: 0,
    sick_leave: 0,
    official_leave: 0,
    early_leave: 0,
    absent: 0,
  };

  let lateCount = 0;
  let earlyLeaveCount = 0;
  let autoLogoutCount = 0;
  let normalCheckInCount = 0;
  let normalCheckOutCount = 0;
  let earlyClockOutCount = 0;
  let remoteDetectedCount = 0;
  let directAccessCount = 0;
  let rawAutoPenaltyTotal = 0;
  let excusedPenaltyTotal = 0;
  let finalAttendancePenalty = 0;

  const todayStr = getTodayKST();

  for (const rec of dailyList) {
    const hasCheck = (rec.checkIn && rec.checkIn !== '-') || (rec.checkOut && rec.checkOut !== '-');
    const isPendingFuture = Boolean(
      (rec.isFuture || (rec.date > todayStr && !hasCheck)) && !rec.hasManualOverride && !hasCheck
    );

    // 미도래 미래 날짜(오늘 이후 날짜이면서 출퇴근 기록이 없고 수기 지정이 없는 날)는 실근무일수 및 정기휴무일 집계에서 완전 제외
    if (isPendingFuture) {
      continue;
    }

    const dtMeta = DAY_TYPE_MAP[rec.dayType] || DAY_TYPE_MAP.work;

    if (rec.dayType === 'work') {
      workDays += 1;
    } else if (rec.dayType === 'early_leave') {
      workDays += 1;
      earlyLeaveCount += 1;
      leaveBreakdown.early_leave += 1;
    } else if (rec.dayType === 'sub_leave' || rec.dayType === 'half_am' || rec.dayType === 'half_pm') {
      totalLeaveDays += 1;
      leaveBreakdown.sub_leave = (leaveBreakdown.sub_leave || 0) + 1;
    } else if (rec.dayType === 'regular_off') {
      regularOffDays += 1;
    } else if (rec.dayType === 'absent') {
      leaveBreakdown.absent += 1;
    } else if (dtMeta.isLeave) {
      totalLeaveDays += dtMeta.leaveWeight;
      if (leaveBreakdown[rec.dayType] !== undefined) {
        leaveBreakdown[rec.dayType] += 1;
      }
    }

    if (rec.lateType && rec.dayType !== 'absent') {
      lateCount += 1;
    }
    if (rec.earlyType === '20시자동퇴근' || rec.autoLogout) {
      autoLogoutCount += 1;
    }
    if (rec.earlyType === '일찍퇴근') {
      earlyClockOutCount += 1;
    }

    const isNormalCheckIn =
      (rec.dayType === 'work' || rec.dayType === 'early_leave') &&
      Boolean(rec.checkIn && rec.checkIn !== '-') &&
      !rec.lateType;
    if (isNormalCheckIn) {
      normalCheckInCount += 1;
    }

    const isNormalCheckOut =
      rec.dayType === 'work' &&
      Boolean(rec.checkOut && rec.checkOut !== '-') &&
      !rec.autoLogout &&
      rec.earlyType !== '20시자동퇴근' &&
      rec.earlyType !== '일찍퇴근';
    if (isNormalCheckOut) {
      normalCheckOutCount += 1;
    }

    if (Boolean(rec.remoteDetected)) {
      remoteDetectedCount += 1;
    }

    const hasAnyCheck = Boolean((rec.checkIn && rec.checkIn !== '-') || (rec.checkOut && rec.checkOut !== '-'));
    if (hasAnyCheck && !rec.remoteDetected) {
      directAccessCount += 1;
    }

    const autoPts = Number(rec.autoPenaltyPoints) || 0;
    const finalPts = Number(rec.finalPenaltyPoints) || 0;
    rawAutoPenaltyTotal += autoPts;
    if (rec.isPenaltyExcused && autoPts < 0) {
      excusedPenaltyTotal += Math.abs(autoPts);
    }
    finalAttendancePenalty += finalPts;
  }

  let rewardTotal = 0;
  let adminPenaltyTotal = 0;
  let rewardCount = 0;
  let penaltyCount = 0;

  for (const item of rewardPenaltyList) {
    const pts = Number(item.points) || 0;
    if (pts >= 0) {
      rewardTotal += pts;
      rewardCount += 1;
    } else {
      adminPenaltyTotal += pts;
      penaltyCount += 1;
    }
  }

  const netRewardPenalty = rewardTotal + adminPenaltyTotal;
  const rawScore = 100 + finalAttendancePenalty + netRewardPenalty;
  const finalPercentage = Number(Math.max(0, Math.min(100, rawScore)).toFixed(1));
  const gradeInfo = getGradeInfo(finalPercentage, scoringSettings?.gradeCriteria);

  return {
    workerId: worker.workerId,
    siteId: worker.siteId,
    siteName: worker.siteName,
    workerName: worker.workerName,
    position: worker.position,
    phone: worker.phone,
    workDays,
    regularOffDays,
    totalLeaveDays,
    leaveBreakdown,
    lateCount,
    earlyLeaveCount,
    autoLogoutCount,
    normalCheckInCount,
    normalCheckOutCount,
    earlyClockOutCount,
    remoteDetectedCount,
    directAccessCount,
    absentDays: leaveBreakdown.absent || 0,
    rawAutoPenaltyTotal,
    excusedPenaltyTotal,
    finalAttendancePenalty,
    rewardTotal,
    adminPenaltyTotal,
    netRewardPenalty,
    rewardCount,
    penaltyCount,
    rawScore,
    finalPercentage,
    grade: gradeInfo.grade,
    gradeInfo,
    isConfirmed: Boolean(workerRecord?.isConfirmed),
    confirmedAt: workerRecord?.confirmedAt || null,
    evaluatorComment: workerRecord?.evaluatorComment || '',
    rewardPenaltyList,
    dailyList,
  };
}

/**
 * 특정 연도에 대해 특정 근무자의 1월~12월 원본 레코드를 취합합니다.
 */
export function getWorkerMonthRecord(worker, year, targetMonth, currentEditingMonth, currentMonthWorkerRecord) {
  if (targetMonth === currentEditingMonth && currentMonthWorkerRecord) {
    return currentMonthWorkerRecord;
  }

  const storageKey = `${STORAGE_KEY_PREFIX}_${year}_${targetMonth}`;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && parsed[worker.workerId]) {
        return parsed[worker.workerId];
      }
    }
  } catch (err) {
    console.warn('[hrAnnualService] localStorage 로드 실패:', err);
  }

  return createEmptyWorkerMonthlyRecord(worker, year, targetMonth);
}

/**
 * 저장된 연간 평가 메타데이터(연봉협상 의견 등)를 로드합니다.
 */
export function loadAnnualWorkerMeta(year, workerId) {
  const key = `${ANNUAL_EVAL_STORAGE_PREFIX}_${year}_${workerId}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved) {
      return JSON.parse(saved);
    }
  } catch (err) {
    console.warn('[hrAnnualService] loadAnnualWorkerMeta 오류:', err);
  }
  return null;
}

/**
 * 연간 평가 메타데이터를 저장합니다.
 */
export function saveAnnualWorkerMeta(year, workerId, meta) {
  const key = `${ANNUAL_EVAL_STORAGE_PREFIX}_${year}_${workerId}`;
  try {
    localStorage.setItem(key, JSON.stringify(meta));
  } catch (err) {
    console.warn('[hrAnnualService] saveAnnualWorkerMeta 오류:', err);
  }
}

/**
 * 단일 근무자의 1년(1월~12월) 데이터를 완전 집계합니다.
 */
export function calculateWorkerAnnualSummary(
  worker,
  year,
  currentMonth,
  currentMonthWorkerRecord,
  annualMetaState = {},
  scoringSettings = null,
  monthCache = null
) {
  const monthlySummaries = [];
  const allTimelineItems = [];

  let sumPercentage = 0;
  let annualWorkDays = 0;
  let annualRegularOffDays = 0;
  let annualTotalLeaveDays = 0;
  const annualLeaveBreakdown = {
    monthly_leave: 0,
    annual_leave: 0,
    sub_leave: 0,
    family_leave: 0,
    sick_leave: 0,
    official_leave: 0,
    absent: 0,
  };

  let annualLateCount = 0;
  let annualEarlyLeaveCount = 0;
  let annualAutoLogoutCount = 0;
  let annualNormalCheckInCount = 0;
  let annualNormalCheckOutCount = 0;
  let annualEarlyClockOutCount = 0;
  let annualRemoteDetectedCount = 0;
  let annualDirectAccessCount = 0;
  let annualAbsentDays = 0;
  let annualFinalAttendancePenalty = 0;
  let annualExcusedPenaltyTotal = 0;
  let annualRewardTotal = 0;
  let annualPenaltyTotal = 0;
  let annualRewardCount = 0;
  let annualPenaltyCount = 0;

  for (let m = 1; m <= 12; m++) {
    let mRec = null;
    if (m === currentMonth && currentMonthWorkerRecord) {
      mRec = currentMonthWorkerRecord;
    } else if (monthCache) {
      mRec = monthCache[m]?.[worker?.workerId] || null;
    } else {
      mRec = getWorkerMonthRecord(worker, year, m, currentMonth, currentMonthWorkerRecord);
    }

    if (!mRec && worker) {
      mRec = createEmptyWorkerMonthlyRecord(worker, year, m);
    }
    const mSum = calculateWorkerMonthlySummary(worker, mRec, scoringSettings);
    mSum.month = m;
    monthlySummaries.push(mSum);

    sumPercentage += mSum.finalPercentage;
    annualWorkDays += mSum.workDays;
    annualRegularOffDays += mSum.regularOffDays;
    annualTotalLeaveDays += mSum.totalLeaveDays;

    Object.keys(annualLeaveBreakdown).forEach((key) => {
      annualLeaveBreakdown[key] += mSum.leaveBreakdown?.[key] || 0;
    });

    annualLateCount += mSum.lateCount;
    annualEarlyLeaveCount += mSum.earlyLeaveCount;
    annualAutoLogoutCount += mSum.autoLogoutCount;
    annualNormalCheckInCount += mSum.normalCheckInCount || 0;
    annualNormalCheckOutCount += mSum.normalCheckOutCount || 0;
    annualEarlyClockOutCount += mSum.earlyClockOutCount || 0;
    annualRemoteDetectedCount += mSum.remoteDetectedCount || 0;
    annualDirectAccessCount += mSum.directAccessCount || 0;
    annualAbsentDays += mSum.absentDays || 0;
    annualFinalAttendancePenalty += mSum.finalAttendancePenalty;
    annualExcusedPenaltyTotal += mSum.excusedPenaltyTotal;
    annualRewardTotal += mSum.rewardTotal;
    annualPenaltyTotal += mSum.adminPenaltyTotal;
    annualRewardCount += mSum.rewardCount;
    annualPenaltyCount += mSum.penaltyCount;

    // 상벌점 타임라인 수집 (월 정보 부착)
    (mSum.rewardPenaltyList || []).forEach((item) => {
      allTimelineItems.push({
        ...item,
        month: m,
      });
    });
  }

  // 날짜 내림차순 정렬 (최신 순)
  allTimelineItems.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const annualAvgScore = Number((sumPercentage / 12).toFixed(1));
  const annualGradeInfo = getGradeInfo(annualAvgScore, scoringSettings?.gradeCriteria);
  const annualNetRewardPenalty = annualRewardTotal + annualPenaltyTotal;
  const annualAttendanceIssuesCount = annualLateCount + annualEarlyLeaveCount + annualAutoLogoutCount;

  // 영속화된 메타데이터 병합
  const savedMeta = annualMetaState[worker.workerId] || loadAnnualWorkerMeta(year, worker.workerId) || {};
  const salaryRecommendation =
    savedMeta.salaryRecommendation || getDefaultSalaryRecommendation(annualGradeInfo.grade);
  const annualComment =
    savedMeta.annualComment !== undefined
      ? savedMeta.annualComment
      : getDefaultAnnualComment(worker, annualGradeInfo.grade, annualAvgScore, 1, 14);
  const isAnnualConfirmed = Boolean(savedMeta.isAnnualConfirmed);
  const annualConfirmedAt = savedMeta.annualConfirmedAt || null;

  return {
    workerId: worker.workerId,
    siteId: worker.siteId,
    siteName: worker.siteName,
    workerName: worker.workerName,
    position: worker.position,
    phone: worker.phone,
    year,
    monthlySummaries,
    annualAvgScore,
    annualGrade: annualGradeInfo.grade,
    annualGradeInfo,
    annualWorkDays,
    annualRegularOffDays,
    annualTotalLeaveDays,
    annualLeaveBreakdown,
    annualLateCount,
    annualEarlyLeaveCount,
    annualAutoLogoutCount,
    annualNormalCheckInCount,
    annualNormalCheckOutCount,
    annualEarlyClockOutCount,
    annualRemoteDetectedCount,
    annualDirectAccessCount,
    annualAbsentDays,
    annualAttendanceIssuesCount,
    annualFinalAttendancePenalty,
    annualExcusedPenaltyTotal,
    annualRewardTotal,
    annualPenaltyTotal,
    annualNetRewardPenalty,
    annualRewardCount,
    annualPenaltyCount,
    annualRewardPenaltyTimeline: allTimelineItems,
    salaryRecommendation,
    annualComment,
    annualRank: 1,
    totalWorkers: 1,
    isAnnualConfirmed,
    annualConfirmedAt,
  };
}

/**
 * 전체 현장 근무자들의 연간 누적 고과 순위를 계산합니다.
 */
export function calculateAllWorkersAnnualRanking(
  workers,
  year,
  currentMonth,
  monthlyRecordsMap,
  annualMetaState = {},
  scoringSettings = null,
  overrideMonthCache = null
) {
  if (!Array.isArray(workers) || workers.length === 0) {
    return { rankedList: [], workerMap: {} };
  }

  // 12개 월의 실제 데이터(overrideMonthCache) 또는 localStorage 데이터 사용
  const monthCache = overrideMonthCache ? { ...overrideMonthCache } : {};
  if (!overrideMonthCache) {
    for (let m = 1; m <= 12; m++) {
      if (m === currentMonth && monthlyRecordsMap) {
        monthCache[m] = monthlyRecordsMap;
      } else {
        const storageKey = `${STORAGE_KEY_PREFIX}_${year}_${m}`;
        try {
          const saved = localStorage.getItem(storageKey);
          monthCache[m] = saved ? JSON.parse(saved) : null;
        } catch {
          monthCache[m] = null;
        }
      }
    }
  } else if (monthlyRecordsMap) {
    monthCache[currentMonth] = monthlyRecordsMap;
  }

  const summaries = workers.map((w) =>
    calculateWorkerAnnualSummary(w, year, currentMonth, monthlyRecordsMap?.[w.workerId], annualMetaState, scoringSettings, monthCache)
  );

  // 연간 평균 고과점수 내림차순 -> 실근무일수 내림차순 -> 현장명 가나다순 정렬
  const sorted = [...summaries].sort((a, b) => {
    if (b.annualAvgScore !== a.annualAvgScore) return b.annualAvgScore - a.annualAvgScore;
    if (b.annualWorkDays !== a.annualWorkDays) return b.annualWorkDays - a.annualWorkDays;
    return a.siteName.localeCompare(b.siteName, 'ko');
  });

  const totalWorkers = sorted.length;
  const rankedList = sorted.map((item, index) => {
    const rank = index + 1;
    // 기본 코멘트에 실제 순위 반영
    let finalComment = item.annualComment;
    if (!item.isAnnualConfirmed && (!item.annualComment || item.annualComment.includes('1위'))) {
      finalComment = getDefaultAnnualComment(
        item,
        item.annualGradeInfo.grade,
        item.annualAvgScore,
        rank,
        totalWorkers
      );
    }
    return {
      ...item,
      annualRank: rank,
      totalWorkers,
      annualComment: finalComment,
    };
  });

  const workerMap = Object.fromEntries(rankedList.map((item) => [item.workerId, item]));
  return {
    rankedList,
    workerMap,
  };
}
