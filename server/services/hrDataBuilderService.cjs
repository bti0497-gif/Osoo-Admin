'use strict';

/**
 * hrDataBuilderService.cjs
 * ─────────────────────────────────────────────────────────────────────
 * 실제 Google Sheets(현장/회원) 및 BigQuery(출결/게시판) 데이터를
 * 인사고과 표준 모델로 결합·가공하는 빌더 서비스
 */

const { getSites } = require('./sitesSheetsService.cjs');
const { getMembers } = require('./membersSheetsService.cjs');

/**
 * KST 현재 시각 정보
 */
function getNowKST() {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return {
    dateStr: kst.toISOString().split('T')[0],
    hour: kst.getUTCHours(),
    minute: kst.getUTCMinutes(),
  };
}

/**
 * 1. 실제 활성 사업소 및 실제 담당 현장관리자 목록 매핑
 */
async function getActiveWorkers() {
  let masterSites = [];
  let members = [];

  try {
    masterSites = await getSites();
  } catch (err) {
    console.warn('[hrDataBuilderService] getSites 실패:', err.message);
  }

  try {
    members = await getMembers();
  } catch (err) {
    console.warn('[hrDataBuilderService] getMembers 실패:', err.message);
  }

  const activeSites = (masterSites || [])
    .filter((s) => {
      const active = s.is_active === 1 || s.is_active === '1' || s.is_active === true;
      const sName = String(s.site_name || '').trim();
      return active && sName !== '오수처리장' && sName !== '양북임시휴게소';
    })
    .sort((a, b) => String(a.site_name || '').localeCompare(String(b.site_name || ''), 'ko'));

  const workers = activeSites.map((site) => {
    const sName = String(site.site_name || '').trim();
    const sId = String(site.id || '').trim();
    const mName = String(site.manager_name || '').trim();

    // 회원 시트 매핑: 1) site_name1 일치, 2) 이름 일치
    const matchedMember = (members || []).find((m) => {
      const memSite = String(m.site_name1 || '').trim();
      const memName = String(m.name || '').trim();
      return (memSite && memSite === sName) || (mName && memName === mName);
    });

    const finalWorkerName = matchedMember?.name || mName || '현장관리자';
    const isSpecialRole = matchedMember?.role === 'admin' || matchedMember?.role === 'group_admin';

    return {
      workerId: sId,
      siteId: sId,
      siteName: sName,
      workerName: finalWorkerName,
      position: isSpecialRole ? '관리자' : '현장소장',
      phone: String(matchedMember?.phone || '').trim(),
      method: site.method || 'A2O',
      series: site.series || '1계열',
    };
  });

  return workers;
}

/**
 * 출퇴근 시각 및 근무형태 벌점 계산
 */
function computeAutoPenalty({ dayType, checkIn, checkOut, autoLogout, isFuture }, customRules = null, customWorkHours = null) {
  if (isFuture) {
    return {
      autoPenaltyPoints: 0,
      lateType: null,
      earlyType: null,
      penaltyBadges: [],
    };
  }

  const rules = customRules?.autoPenalty || customRules || {
    late10m: -1,
    late30m: -2,
    late60m: -3,
    early10m: -1,
    early30m: -2,
    early60m: -3,
    autoLogout: -2,
    absent: -10,
  };

  const workHours = customWorkHours || customRules?.workHours || {
    workStartTime: '09:00',
    workEndTime: '17:00',
  };

  if (dayType === 'absent') {
    const pts = rules.absent !== undefined ? rules.absent : -10;
    return {
      autoPenaltyPoints: pts,
      lateType: '무단결근',
      earlyType: null,
      penaltyBadges: [{ label: `무단결근 ${pts}`, color: '#991b1b', bg: '#fecaca' }],
    };
  }

  // 조퇴(신청): 관리자가 조퇴로 지정한 날은 벌점 0점 부과 및 조퇴 건수만 집계
  if (dayType === 'early_leave') {
    return {
      autoPenaltyPoints: 0,
      lateType: null,
      earlyType: '조퇴신청',
      penaltyBadges: [{ label: '조퇴(신청)', color: '#e11d48', bg: '#ffe4e6' }],
    };
  }

  if (dayType !== 'work') {
    return {
      autoPenaltyPoints: 0,
      lateType: null,
      earlyType: null,
      penaltyBadges: [],
    };
  }

  const [sH, sM] = String(workHours.workStartTime || '09:00').split(':').map(Number);
  const [eH, eM] = String(workHours.workEndTime || '17:00').split(':').map(Number);
  const startMin = (Number.isNaN(sH) ? 9 : sH) * 60 + (Number.isNaN(sM) ? 0 : sM);
  const endMin = (Number.isNaN(eH) ? 17 : eH) * 60 + (Number.isNaN(eM) ? 0 : eM);

  let points = 0;
  let lateType = null;
  let earlyType = null;
  const penaltyBadges = [];

  // 출근 판정 (10분까지는 봐줌 = 0점)
  if (checkIn && checkIn !== '-') {
    const parts = checkIn.split(':').map(Number);
    const hh = parts[0];
    const mm = parts[1];
    if (!Number.isNaN(hh) && !Number.isNaN(mm)) {
      const inMin = hh * 60 + mm;
      if (inMin > startMin + 60) {
        // 1시간 초과 지각
        const p = rules.late60m ?? rules.lateSevere ?? -3;
        points += p;
        lateType = '심한지각';
        penaltyBadges.push({ label: `지각 ${p}`, color: '#dc2626', bg: '#fee2e2' });
      } else if (inMin > startMin + 30) {
        // 30분 초과 ~ 1시간 이하 지각
        const p = rules.late30m ?? rules.lateNormal ?? -2;
        points += p;
        lateType = '일반지각';
        penaltyBadges.push({ label: `지각 ${p}`, color: '#ea580c', bg: '#ffedd5' });
      } else if (inMin > startMin + 10) {
        // 10분 초과 ~ 30분 이하 지각
        const p = rules.late10m ?? rules.lateMinor ?? -1;
        points += p;
        lateType = '경미지각';
        penaltyBadges.push({ label: `지각 ${p}`, color: '#d97706', bg: '#fef3c7' });
      }
      // inMin <= startMin + 10: 10분 유예 인정 (0점)
    }
  }

  // 퇴근 판정 (퇴근 10분 전부터 정상 인정)
  if (autoLogout || (typeof checkOut === 'string' && checkOut.startsWith('20:00'))) {
    const p = rules.autoLogout !== undefined ? rules.autoLogout : -2;
    points += p;
    earlyType = '20시자동퇴근';
    penaltyBadges.push({ label: `20시자동 ${p}`, color: '#ea580c', bg: '#ffedd5' });
  } else if (checkOut && checkOut !== '-') {
    const parts = checkOut.split(':').map(Number);
    const hh = parts[0];
    const mm = parts[1];
    if (!Number.isNaN(hh) && !Number.isNaN(mm)) {
      const outMin = hh * 60 + mm;
      if (outMin < endMin - 60) {
        // 1시간 초과 일찍 퇴근
        const p = rules.early60m ?? -3;
        points += p;
        earlyType = '일찍퇴근';
        penaltyBadges.push({ label: `일찍퇴근 ${p}`, color: '#dc2626', bg: '#fee2e2' });
      } else if (outMin < endMin - 30) {
        // 30분 전 초과 ~ 1시간 전 이하
        const p = rules.early30m ?? rules.earlyLeave ?? -2;
        points += p;
        earlyType = '일찍퇴근';
        penaltyBadges.push({ label: `일찍퇴근 ${p}`, color: '#ea580c', bg: '#ffedd5' });
      } else if (outMin < endMin - 10) {
        // 10분 전 초과 ~ 30분 전 이하
        const p = rules.early10m ?? -1;
        points += p;
        earlyType = '일찍퇴근';
        penaltyBadges.push({ label: `일찍퇴근 ${p}`, color: '#f59e0b', bg: '#fef3c7' });
      }
      // outMin >= endMin - 10: 퇴근 10분 전부터 정상 인정 (0점)
    }
  }

  return {
    autoPenaltyPoints: points,
    lateType,
    earlyType,
    penaltyBadges,
  };
}

/**
 * 2. 실제 BigQuery 출퇴근 로그 + 중앙관리자 수기 저장 레코드 결합
 */
function buildDailyRecordsMap({ workers, year, month, attendanceRows = [], manualDailyRows = [], scoringRules = null, workHours = null }) {
  const daysInMonth = new Date(year, month, 0).getDate();
  const { dateStr: todayKst } = getNowKST();
  const dailyRecordsMap = {};

  // 빠른 탐색을 위한 인덱싱
  // 1) BigQuery 출결: key = `${date}|${site_id}` 또는 `${date}|${site_name}`
  const bqAttMap = new Map();
  for (const row of attendanceRows) {
    const rDate = String(row.date || '').slice(0, 10);
    const sId = String(row.site_id || '').trim();
    const sName = String(row.site_name || '').trim();
    const mName = String(row.member_name || '').trim();

    if (rDate && sId) bqAttMap.set(`${rDate}|id:${sId}`, row);
    if (rDate && sName) bqAttMap.set(`${rDate}|name:${sName}`, row);
    if (rDate && mName) bqAttMap.set(`${rDate}|mem:${mName}`, row);
  }

  // 2) 중앙관리자 저장 수기 레코드: key = `${work_date}|${worker_id}` 또는 `${work_date}|${site_id}`
  const manualMap = new Map();
  for (const mr of manualDailyRows) {
    const wDate = String(mr.work_date || '').slice(0, 10);
    const wId = String(mr.worker_id || mr.site_id || '').trim();
    if (wDate && wId) manualMap.set(`${wDate}|${wId}`, mr);
  }

  for (const worker of workers) {
    const wId = worker.workerId;
    dailyRecordsMap[wId] = {};

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dow = new Date(year, month - 1, day).getDay();
      const isDateAfterToday = dateStr > todayKst;

      let dayType = 'work';
      let checkIn = '-';
      let checkOut = '-';
      let autoLogout = false;
      let leaveReason = '';
      let lateReason = '';
      let earlyLeaveReason = '';
      let isPenaltyExcused = false;

      // BigQuery 출결 탐색
      const bqRow =
        bqAttMap.get(`${dateStr}|id:${worker.siteId}`) ||
        bqAttMap.get(`${dateStr}|name:${worker.siteName}`) ||
        bqAttMap.get(`${dateStr}|mem:${worker.workerName}`) ||
        null;

      const remoteDetected = bqRow ? Boolean(bqRow.remote_session_detected) : false;
      const remoteType = bqRow && bqRow.remote_session_type ? String(bqRow.remote_session_type) : '';
      const remoteEvidence = bqRow && bqRow.remote_session_evidence ? String(bqRow.remote_session_evidence) : '';
      const locationMatched = bqRow && bqRow.location_matched !== undefined ? Boolean(bqRow.location_matched) : true;

      if (bqRow && (bqRow.login_time || bqRow.logout_time)) {
        // 실제 로그인/로그아웃 기록 있음
        dayType = 'work';
        checkIn = bqRow.login_time ? String(bqRow.login_time).slice(0, 5) : '-';
        if (bqRow.logout_time) {
          const lOut = String(bqRow.logout_time);
          if (bqRow.auto_logout || lOut.startsWith('20:00')) {
            checkOut = '20:00';
            autoLogout = true;
          } else {
            checkOut = lOut.slice(0, 5);
          }
        } else {
          checkOut = '-';
        }
      } else if (isDateAfterToday) {
        // 미래 날짜: 아직 도래하지 않은 날짜 -> 빈 상태/예정
        dayType = 'work';
        checkIn = '-';
        checkOut = '-';
      } else {
        // 과거 날짜 중 출근·퇴근 기록이 둘 다 없는 날 = 규정상 휴무일 (regular_off)
        dayType = 'regular_off';
        checkIn = '-';
        checkOut = '-';
      }

      // 중앙관리자 수기 저장 레코드 오버레이 (휴가 변경, 사유 등록, 참작 면제 등)
      let hasManualOverride = false;
      const manual = manualMap.get(`${dateStr}|${wId}`) || manualMap.get(`${dateStr}|${worker.siteId}`);
      if (manual) {
        hasManualOverride = true;
        if (manual.day_type) {
          dayType = (manual.day_type === 'half_am' || manual.day_type === 'half_pm')
            ? 'sub_leave'
            : manual.day_type;
        }
        if (manual.login_time && manual.login_time !== '-') checkIn = manual.login_time;
        if (manual.logout_time && manual.logout_time !== '-') {
          checkOut = String(manual.logout_time).replace(/\s*\([^)]*\)/g, '').trim();
        }
        if (manual.is_auto_logout !== undefined) autoLogout = Boolean(manual.is_auto_logout);
        leaveReason = manual.leave_reason || '';
        lateReason = manual.late_reason || '';
        earlyLeaveReason = manual.early_leave_reason || '';
        isPenaltyExcused = Boolean(manual.is_penalty_excused);
      }

      const hasCheckRecord = (checkIn && checkIn !== '-') || (checkOut && checkOut !== '-');
      // 오늘 이후(내일부터)이고 출퇴근 기록이 없으며 수기 지정도 없는 날 = 미도래 미래 날짜
      const isFuture = isDateAfterToday && !hasCheckRecord && !hasManualOverride;

      // 벌점 계산: 미래 날짜는 벌점 0점 및 배지 미부과
      let penaltyInfo = isFuture
        ? { autoPenaltyPoints: 0, lateType: null, earlyType: null, penaltyBadges: [] }
        : computeAutoPenalty({ dayType, checkIn, checkOut, autoLogout, isFuture }, scoringRules, workHours);

      const finalPenaltyPoints = (isFuture || isPenaltyExcused) ? 0 : penaltyInfo.autoPenaltyPoints;

      dailyRecordsMap[wId][dateStr] = {
        date: dateStr,
        day,
        dow,
        dayType,
        checkIn,
        checkOut,
        autoLogout: isFuture ? false : autoLogout,
        leaveReason,
        lateReason,
        earlyLeaveReason,
        autoPenaltyPoints: isFuture ? 0 : penaltyInfo.autoPenaltyPoints,
        isPenaltyExcused,
        finalPenaltyPoints,
        penaltyBadges: isFuture ? [] : penaltyInfo.penaltyBadges,
        lateType: isFuture ? null : penaltyInfo.lateType,
        earlyType: isFuture ? null : penaltyInfo.earlyType,
        remoteDetected: isFuture ? false : remoteDetected,
        remoteType: isFuture ? '' : remoteType,
        remoteEvidence: isFuture ? '' : remoteEvidence,
        locationMatched: isFuture ? true : locationMatched,
        isFuture,
        hasManualOverride,
      };
    }
  }

  return dailyRecordsMap;
}

module.exports = {
  getNowKST,
  getActiveWorkers,
  computeAutoPenalty,
  buildDailyRecordsMap,
};
