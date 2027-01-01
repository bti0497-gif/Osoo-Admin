const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const JSZip = require('jszip');
const {
  drive,
  isDriveConfigured,
  getDriveRootFolderId,
  getOrCreateFolder,
  getOrCreateFolderPath,
  uploadBufferToFolder,
  listFilesFolder,
  findAllFilesInFolder,
  downloadDriveFileBuffer,
  getSingleSettlementRootFolder,
  findFolderInParent,
} = require('../services/driveService.cjs');
const {
  getSettlementSummary,
  getTemplateList,
  getTemplateFilePath,
  ensureWritableTemplateFilePath,
  ensureTemplateFileAsync,
  saveTemplateFile,
  deleteTemplateFile,
  SETTLEMENT_TARGET_SITES,
} = require('../services/settlementService.cjs');
const { ensureSettlementEvidence, getDesktopDirectories, getEvidenceCacheDir } = require('../services/settlementEvidenceSyncService.cjs');
const {
  recordUploadedSettlementSourceFile,
  checkUploadedSettlementSourceFile,
} = require('../services/settlementSourceManifestService.cjs');
const templateDriveService = require('../services/settlementTemplateDriveService.cjs');
const { getAssignedSitesForManager } = require('../services/centralManagersSheetsService.cjs');
const {
  getReportSiteList,
  getMonthlyReportData,
  getMonthlyReportUsageSummary,
  transformToReportData,
} = require('../services/monthlyReportService.cjs');
const {
  getSiteSettlementVendors,
  seedSiteSettlementVendors,
  upsertSiteSettlementVendors,
} = require('../services/siteSettlementVendorsSheetsService.cjs');
const {
  getSiteVendorKeywords,
  clearVendorResolverCache,
} = require('../services/settlementVendorResolver.cjs');
const {
  generateCheongjuHwpReport,
  prewarmHwpEngine,
  isSettlementSeason,
} = require('../services/hwpSettlementService.cjs');
const {
  findCheongjuInvoiceFile,
  generateCheongjuStatementPng,
  extractCheongjuInvoiceFields,
} = require('../services/cheongjuStatementGeneratorService.cjs');
const {
  generateJukamBusanExcelReport,
  generateJukamSeoulExcelReport,
} = require('../services/jukamSettlementService.cjs');
const { generateCheonanBusanExcelReport } = require('../services/cheonanSettlementService.cjs');
const { generateHongcheonExcelReport } = require('../services/hongcheonSettlementService.cjs');
const {
  getHongcheonEvidenceStatus,
  saveHongcheonEvidence,
  generateHongcheonHwpReport,
} = require('../services/hongcheonHwpService.cjs');
const {
  getCheongsongEvidenceStatus,
  generateCheongsongHwpReport,
} = require('../services/cheongsongSettlementService.cjs');
const {
  getGeumwangEvidenceStatus,
  generateGeumwangHwpReport,
} = require('../services/geumwangSettlementService.cjs');
const {
  getMiryangEvidenceStatus,
  generateMiryangExcelReport,
  generateMiryangHwpReport,
  generateMiryangAllReports,
} = require('../services/miryangSettlementService.cjs');
const {
  getGochangEvidenceStatus,
  generateGochangExcelReport,
  generateGochangAllReports,
} = require('../services/gochangSettlementService.cjs');
const {
  getAndongEvidenceStatus,
  generateAndongHwpReport,
  generateAndongExcelReport,
  generateAndongAllReports,
} = require('../services/andongSettlementService.cjs');
const {
  getSeonsanEvidenceStatus,
  generateSeonsanHwpReport,
  generateSeonsanAllReports,
} = require('../services/seonsanSettlementService.cjs');
const {
  getHoengseongStatus,
  generateHoengseongInflowReport,
  generateHoengseongKitMedReport,
  generateHoengseongAllReports,
} = require('../services/hoengseongSettlementService.cjs');
const { getMonthlyPhotoSummary } = require('../services/photoExportService.cjs');
const { downloadSettlementDocs } = require('../services/settlementDocDownloadService.cjs');

// 메모리 스토리지 multer 설정 (최대 250MB 허용 - 대용량 HWP 보고서 지원)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 250 * 1024 * 1024 },
});

module.exports = function createSettlementRoutes(db, BASE_DIR, appDataPath) {
  const router = express.Router();

  /**
   * GET /api/settlement/site-vendor-mappings
   * 현장별 정산 거래처(슬러지, 약품, 수질, 키트) 구글 시트 매핑 조회
   */
  router.get('/site-vendor-mappings', async (req, res) => {
    try {
      const mappings = await getSiteSettlementVendors();
      res.json({ success: true, mappings });
    } catch (err) {
      console.error('[settlementRoutes] 현장별 거래처 매핑 조회 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/site-vendor-mappings
   * 현장별 정산 거래처 매핑 수정/등록
   */
  router.post('/site-vendor-mappings', async (req, res) => {
    try {
      const mapping = await upsertSiteSettlementVendors(req.body);
      clearVendorResolverCache();
      res.json({ success: true, mapping });
    } catch (err) {
      console.error('[settlementRoutes] 현장별 거래처 매핑 등록 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/site-vendor-mappings/seed
   * 현장별 정산 거래처 시트 초기 행 생성
   */
  router.post('/site-vendor-mappings/seed', async (req, res) => {
    try {
      const mappings = await seedSiteSettlementVendors(req.body?.sites || []);
      res.json({ success: true, mappings });
    } catch (err) {
      console.error('[settlementRoutes] 현장별 거래처 시트 시딩 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/sites
   * 정산 지원 대상 현장 목록 (userId, userName 쿼리 전달 시 담당 현장 필터링)
   */
  router.get('/sites', async (req, res) => {
    try {
      const { userId, userName } = req.query;
      let sites = SETTLEMENT_TARGET_SITES;

      if (userId || userName) {
        const assigned = await getAssignedSitesForManager(userId, userName);
        if (assigned && !assigned.includes('*') && assigned.length > 0) {
          const normalize = (str) => String(str || '').replace(/[\s\-_/()（）\[\]휴게소방향]/g, '').toLowerCase();
          const assignedNorm = assigned.map(normalize);
          sites = SETTLEMENT_TARGET_SITES.filter((site) => {
            const n1 = normalize(site.name);
            const n2 = normalize(site.shortName);
            const n3 = normalize(site.id);
            return assignedNorm.some(
              (a) => a === n1 || a === n2 || a === n3 || n1.includes(a) || a.includes(n1) || n2.includes(a) || a.includes(n2)
            );
          });
        }
      }

      res.json({
        success: true,
        sites,
      });
    } catch (err) {
      console.error('[settlementRoutes] /sites 조회 오류:', err);
      res.json({
        success: true,
        sites: SETTLEMENT_TARGET_SITES,
      });
    }
  });

  /**
   * POST /api/settlement/prewarm-hwp
   * HWP COM 엔진 사전 웜업 (말일~익월2일 정산 시즌 또는 정산 메뉴 진입 시 호출)
   */
  router.post('/prewarm-hwp', async (req, res) => {
    try {
      const force = Boolean(req.body?.force);
      const isSeason = isSettlementSeason();
      // 백그라운드 비동기로 웜업 수행 (클라이언트는 즉시 응답 받음)
      prewarmHwpEngine(force).catch(err => console.warn('[settlementRoutes] Pre-warm background warning:', err.message));
      res.json({
        success: true,
        message: 'HWP COM 엔진 사전 웜업 요청이 접수되었습니다.',
        isSettlementSeason: isSeason,
      });
    } catch (err) {
      console.warn('[settlementRoutes] HWP 사전 웜업 오류:', err.message);
      res.json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/templates
   * 현장별 기본 빈 양식(Excel / HWP) 목록 및 상태 조회
   */
  router.get('/templates', async (req, res) => {
    try {
      // 드라이브에 등록된 최신 양식 자동 동기화
      await templateDriveService.syncAllTemplatesFromDrive().catch((e) => {
        console.warn('[settlementRoutes] 양식 드라이브 동기화 경고:', e.message);
      });
      const templates = getTemplateList();
      res.json({
        success: true,
        templates,
      });
    } catch (err) {
      console.error('[settlementRoutes] 템플릿 목록 조회 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/templates/:filename/download
   * 템플릿 원본 파일 다운로드
   */
  router.get('/templates/:filename/download', async (req, res) => {
    try {
      const { filename } = req.params;
      let filePath = getTemplateFilePath(filename);
      if (!filePath) {
        filePath = await ensureTemplateFileAsync(filename);
      }
      if (!filePath) {
        return res.status(404).json({ success: false, error: '해당 템플릿 파일을 찾을 수 없습니다.' });
      }

      res.download(filePath, path.basename(filePath));
    } catch (err) {
      console.error('[settlementRoutes] 템플릿 다운로드 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/templates/:filename/open
   * 템플릿 파일을 사용자의 PC 기본 프로그램(Excel, 한글 등)으로 직접 열기
   * - AppData(쓰기 가능) 폴더에 없으면 번들/드라이브에서 자동 복사한 후 AppData 내 파일을 열어 즉시 수정/저장 가능
   */
  router.post('/templates/:filename/open', async (req, res) => {
    try {
      const { filename } = req.params;
      let filePath = ensureWritableTemplateFilePath(filename);
      if (!filePath || !fs.existsSync(filePath)) {
        filePath = await ensureTemplateFileAsync(filename);
      }
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ success: false, error: '해당 템플릿 파일을 찾을 수 없습니다.' });
      }

      const { exec } = require('child_process');
      const escapedPath = filePath.replace(/'/g, "''");
      exec(`powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Invoke-Item -LiteralPath '${escapedPath}'"`, (err) => {
        if (err) {
          console.error('[settlementRoutes] 양식 열기 오류:', err);
        }
      });

      res.json({
        success: true,
        message: `${filename} 양식 파일을 열었습니다.`,
        filePath,
      });
    } catch (err) {
      console.error('[settlementRoutes] 양식 열기 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/templates/:id/upload
   * 특정 현장의 기본 빈 양식 신규 등록 / 파일 교체
   */
  router.post('/templates/:id/upload', upload.single('file'), (req, res) => {
    try {
      const { id } = req.params;
      const isSub = req.body?.isSub === 'true' || req.body?.isSub === true;
      if (!req.file) {
        return res.status(400).json({ success: false, error: '업로드할 파일이 없습니다.' });
      }

      const result = saveTemplateFile(id, req.file.buffer, req.file.originalname, isSub);
      res.json({
        success: true,
        message: '양식 파일이 성공적으로 등록/교체되었습니다.',
        ...result,
      });
    } catch (err) {
      console.error('[settlementRoutes] 템플릿 업로드/교체 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * DELETE /api/settlement/templates/:id
   * 특정 현장의 기본 빈 양식 삭제
   */
  router.delete('/templates/:id', (req, res) => {
    try {
      const { id } = req.params;
      const isSub = req.query?.isSub === 'true' || req.query?.isSub === true;
      const updatedSite = deleteTemplateFile(id, isSub);
      res.json({
        success: true,
        message: '양식 파일이 삭제되었습니다.',
        site: updatedSite,
      });
    } catch (err) {
      console.error('[settlementRoutes] 템플릿 삭제 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/summary
   * 월정산 데이터 집계 요약 조회
   * Query: year, month, siteId
   */
  router.get('/summary', async (req, res) => {
    try {
      const { year, month, siteId } = req.query;
      if (!year || !month) {
        return res.status(400).json({ success: false, error: 'year와 month 파라미터는 필수입니다.' });
      }

      const summary = await getSettlementSummary(year, month, siteId || 'all');
      res.json({
        success: true,
        ...summary,
      });
    } catch (err) {
      console.error('[settlementRoutes] summary 조회 오류:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  async function uploadSettlementBufferEntriesToDrive(targetYm, entriesWithBuffers) {
    if (!isDriveConfigured() || !Array.isArray(entriesWithBuffers) || entriesWithBuffers.length === 0) return;
    const monthlyRoot = await getSingleSettlementRootFolder();
    if (!monthlyRoot?.id) return;
    const targetFolder = await getOrCreateFolder(monthlyRoot.id, targetYm);
    if (!targetFolder?.id) return;

    for (const item of entriesWithBuffers) {
      const ext = path.extname(item.fileName).toLowerCase();
      const mimeType = ext === '.png' ? 'image/png' : ext === '.pdf' ? 'application/pdf' : 'image/jpeg';
      await uploadBufferToFolder({
        folderId: targetFolder.id,
        fileName: item.fileName,
        buffer: item.buffer,
        mimeType,
      });
    }
    console.log(`[settlementRoutes] Drive 월정산/${targetYm} 직접 업로드 완료: ${entriesWithBuffers.length}개 파일`);
  }

  const saveMatchedImagesLock = new Map();

  router.post('/save-matched-images', async (req, res) => {
    const targetYm = String(req.body?.targetYm || '').replace(/[^0-9]/g, '');
    const documentType = req.body?.documentType === 'deposit' ? 'deposit' : 'invoice';
    const lockKey = `${targetYm}_${documentType}`;

    // 동시 요청에 의한 중복 업로드/충돌 방지 대기
    let waitCount = 0;
    while (saveMatchedImagesLock.get(lockKey)) {
      await new Promise(r => setTimeout(r, 150));
      waitCount++;
      if (waitCount > 200) break;
    }
    saveMatchedImagesLock.set(lockKey, true);

    try {
      const sourcePdfName = String(req.body?.sourcePdfName || '').trim();
      const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
      if (!/^\d{6}$/.test(targetYm)) return res.status(400).json({ success: false, error: '대상 연월은 YYYYMM 형식이어야 합니다.' });
      if (!entries.length) return res.status(400).json({ success: false, error: '저장할 매칭 이미지가 없습니다.' });
      const documentFolder = documentType === 'deposit' ? '입금표' : '계산서';

      // 로컬 임시 캐시 디렉토리 (바탕화면 증빙 폴더 미사용, Drive 단일 원본)
      const cacheDir = getEvidenceCacheDir(documentFolder, targetYm);
      const savedFiles = [];
      const driveEntries = [];

      entries.forEach((entry) => {
        const match = String(entry.imageDataUrl || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
        if (!match) throw new Error(`유효하지 않은 JPEG 이미지입니다: ${entry.filename || '이름 없음'}`);
        const defaultName = documentType === 'deposit' ? '입금표.jpg' : '계산서.jpg';
        const requested = path.basename(String(entry.filename || defaultName)).replace(/[\\/:*?"<>|]/g, '_');
        const ext = path.extname(requested) || '.jpg';
        const stem = path.basename(requested, ext);
        let fileName = requested;
        if (entry.overwrite === false) {
          let index = 1;
          while (fs.existsSync(path.join(cacheDir, fileName))) fileName = `${stem} (${++index})${ext}`;
        }
        const buf = Buffer.from(match[1], 'base64');
        fs.writeFileSync(path.join(cacheDir, fileName), buf);

        // 청주휴게소 계산서 예외 보관: 바탕화면 월정산/청주마감자료/{targetYm}/계산서에도 자동 저장
        if (documentType === 'invoice' && fileName.includes('청주')) {
          try {
            const desktopDirs = getDesktopDirectories();
            if (desktopDirs.length > 0) {
              const cheongjuInvoiceDir = path.join(desktopDirs[0], '월정산', '청주마감자료', targetYm, '계산서');
              fs.mkdirSync(cheongjuInvoiceDir, { recursive: true });
              fs.writeFileSync(path.join(cheongjuInvoiceDir, fileName), buf);
            }
          } catch (cjErr) {
            console.warn('[settlementRoutes] 청주 계산서 로컬 복사 실패:', cjErr.message);
          }
        }

        savedFiles.push(fileName);
        driveEntries.push({ fileName, buffer: buf });
      });

      // Google Drive 월정산/{targetYm} 폴더로 직접 업로드 (기존 동일명 파일 자동 갱신/덮어쓰기)
      try {
        await uploadSettlementBufferEntriesToDrive(targetYm, driveEntries);
      } catch (uploadError) {
        console.error('[settlementRoutes] Drive 업로드 실패:', uploadError.message);
      }

      // 원본 PDF 파일명이 있으면 공유 매니페스트 및 로컬 캐시에 기록
      if (sourcePdfName) {
        try {
          await recordUploadedSettlementSourceFile({
            fileName: sourcePdfName,
            documentType,
            targetYm,
            count: entries.length,
          });
        } catch (manifestErr) {
          console.warn('[settlementRoutes] sourcePdfName 매니페스트 저장 실패:', manifestErr.message);
        }
      }

      return res.json({
        success: true,
        targetDir: `Google Drive > 월정산 > ${targetYm}`,
        savedFiles,
        driveUploadQueued: isDriveConfigured(),
      });
    } catch (err) {
      console.error('[settlementRoutes] 매칭 이미지 저장 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    } finally {
      saveMatchedImagesLock.delete(lockKey);
    }
  });

  /**
   * GET /api/settlement/check-duplicate-source
   * 계산서/입금표 원본 PDF 파일명 중복 등록 여부 검사 API
   */
  router.get('/check-duplicate-source', async (req, res) => {
    try {
      const fileName = String(req.query?.fileName || '').trim();
      const documentType = String(req.query?.documentType || 'invoice').trim();
      const targetYm = String(req.query?.targetYm || '').replace(/[^0-9]/g, '');

      if (!fileName) {
        return res.status(400).json({ success: false, message: 'fileName 파라미터가 필요합니다.' });
      }

      const dupCheck = await checkUploadedSettlementSourceFile({ fileName, documentType, targetYm });

      return res.json({
        success: true,
        exists: Boolean(dupCheck.exists),
        source: dupCheck.source || null,
        message: dupCheck.exists
          ? `'${fileName}' 원본 파일이 이미 등록되어 있습니다.`
          : '등록되지 않은 신규 파일입니다.',
      });
    } catch (err) {
      console.error('[check-duplicate-source]', err.message);
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  /**
   * GET /api/settlement/check-data-ready
   * 데이터관리에서 필요한 현장 사진/데이터 사전 동기화 및 준비 상태 검사 (차단 없이 항상 ready: true 반환)
   */
  router.get('/check-data-ready', async (req, res) => {
    try {
      const siteId = String(req.query.siteId || '');
      const year = parseInt(req.query.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query.month || (new Date().getMonth() + 1), 10);

      const targetYm = `${year}${String(month).padStart(2, '0')}`;
      const mm = String(month).padStart(2, '0');
      const desktopDirs = getDesktopDirectories();

      // 현장별 대표 사진 폴더 키워드 검색
      const siteObj = SETTLEMENT_TARGET_SITES.find(s => s.id === siteId);
      const siteName = siteObj?.name || '청주휴게소';

      try {
        await ensureSettlementEvidence({ siteName, year, month, targetYm });
      } catch (_) {}

      let foundPath = null;

      for (const desktopDir of desktopDirs) {
        if (!fs.existsSync(desktopDir)) continue;

        // 월정산 및 임시 캐시 폴더 후보 전체 탐색 (Drive 단일 원본 및 마감자료 기준)
        const photoFolderCandidates = [
          path.join(desktopDir, '월정산', '청주마감자료', targetYm),
          path.join(desktopDir, '월정산', '천안마감자료', targetYm),
          path.join(desktopDir, '월정산', '천안(부산)', targetYm),
          path.join(desktopDir, '월정산', '천안(부산방향)', targetYm),
          path.join(desktopDir, '월정산', '죽암휴게소', targetYm),
          path.join(desktopDir, '월정산', '죽암(부산)', targetYm),
          path.join(desktopDir, '월정산', '죽암(서울)', targetYm),
          path.join(desktopDir, '월정산', siteName, targetYm),
          path.join(desktopDir, '월정산', `${siteName}(서울방향)`, targetYm),
          path.join(desktopDir, '월정산', `${siteName}(부산방향)`, targetYm),
          getEvidenceCacheDir('정산서', targetYm),
          getEvidenceCacheDir('명세서', targetYm),
          getEvidenceCacheDir('계산서', targetYm),
          getEvidenceCacheDir('입금표', targetYm),
          getEvidenceCacheDir('성적서', targetYm),
        ];

        for (const candidate of photoFolderCandidates) {
          if (fs.existsSync(candidate)) {
            try {
              const files = fs.readdirSync(candidate);
              if (files.length > 0) {
                foundPath = candidate;
                break;
              }
            } catch (_) {}
          }
        }
        if (foundPath) break;
      }

      return res.json({
        success: true,
        ready: true,
        path: foundPath,
        siteName,
        targetYm,
      });
    } catch (err) {
      console.error('[settlementRoutes] check-data-ready 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/cheongju-statements-status
   * 청주 3대 거래명세서(수질분석-대신, 키트-케이엠, 약품-에이치디이앤씨) 기존 등록 여부 조회
   */
  router.get('/cheongju-statements-status', async (req, res) => {
    try {
      const targetYm = normalizeTargetYm(req.query.targetYm) || `${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}`;
      const numYear = parseInt(targetYm.slice(0, 4), 10);
      const numMonth = parseInt(targetYm.slice(4, 6), 10);
      const statementsDir = getCheongjuStatementsDir(targetYm);
      const cjVendorKw = await getSiteVendorKeywords({ siteName: '청주휴게소(서울방향)' }).catch(() => null);
      const waterStmtKw = cjVendorKw?.water || ['대신', '대신환경기술'];
      const kitStmtKw = cjVendorKw?.kit || ['케이엠', '케이엠에스'];
      const chemStmtKw = cjVendorKw?.medicine || ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일'];

      let waterQualityPath = findCheongjuStatementFile(statementsDir, targetYm, waterStmtKw);
      let kitPath = findCheongjuStatementFile(statementsDir, targetYm, kitStmtKw);
      let chemicalPath = findCheongjuStatementFile(statementsDir, targetYm, chemStmtKw);
      let invoiceWater = findCheongjuInvoiceFile(targetYm, 'waterQuality', waterStmtKw);
      let invoiceKit = findCheongjuInvoiceFile(targetYm, 'kit', kitStmtKw);
      let invoiceChem = findCheongjuInvoiceFile(targetYm, 'chemical', chemStmtKw);

      // 로컬에 하나라도 누락된 경우에만 Drive 동기화를 대기하고, 이미 모두 있으면 즉시 응답
      const hasAllLocalStatements = Boolean(waterQualityPath && kitPath && chemicalPath);
      const hasAllLocalInvoices = Boolean(invoiceWater && invoiceKit && invoiceChem);
      if (!hasAllLocalStatements || !hasAllLocalInvoices) {
        try {
          await ensureSettlementEvidence({ siteName: '청주휴게소(서울방향)', year: numYear, month: numMonth, targetYm });
        } catch (_) {}
        waterQualityPath = findCheongjuStatementFile(statementsDir, targetYm, waterStmtKw);
        kitPath = findCheongjuStatementFile(statementsDir, targetYm, kitStmtKw);
        chemicalPath = findCheongjuStatementFile(statementsDir, targetYm, chemStmtKw);
        invoiceWater = findCheongjuInvoiceFile(targetYm, 'waterQuality', waterStmtKw);
        invoiceKit = findCheongjuInvoiceFile(targetYm, 'kit', kitStmtKw);
        invoiceChem = findCheongjuInvoiceFile(targetYm, 'chemical', chemStmtKw);
      }

      const statements = {
        waterQuality: waterQualityPath ? { exists: true, fileName: path.basename(waterQualityPath), path: waterQualityPath } : { exists: false },
        kit: kitPath ? { exists: true, fileName: path.basename(kitPath), path: kitPath } : { exists: false },
        chemical: chemicalPath ? { exists: true, fileName: path.basename(chemicalPath), path: chemicalPath } : { exists: false },
      };

      const invoices = {
        waterQuality: invoiceWater ? { exists: true, fileName: invoiceWater.fileName } : { exists: false },
        kit: invoiceKit ? { exists: true, fileName: invoiceKit.fileName } : { exists: false },
        chemical: invoiceChem ? { exists: true, fileName: invoiceChem.fileName } : { exists: false },
      };

      const allReady = Boolean(statements.waterQuality.exists && statements.kit.exists && statements.chemical.exists);

      return res.json({
        success: true,
        targetYm,
        allReady,
        statements,
        invoices,
      });
    } catch (err) {
      console.error('[settlementRoutes] cheongju-statements-status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/cheongju-invoice-preview
   * 청주 3대 거래명세서 작성 시 참고할 해당 월 계산서 이미지 미리보기 스트리밍
   */
  router.get('/cheongju-invoice-preview', async (req, res) => {
    try {
      const targetYm = normalizeTargetYm(req.query.targetYm);
      const type = String(req.query.type || '');
      if (!targetYm || !['waterQuality', 'kit', 'chemical'].includes(type)) {
        return res.status(400).json({ success: false, error: '유효하지 않은 계산서 미리보기 요청입니다.' });
      }

      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');

      let found = findCheongjuInvoiceFile(targetYm, type);
      if (!found) {
        const numYear = parseInt(targetYm.slice(0, 4), 10);
        const numMonth = parseInt(targetYm.slice(4, 6), 10);
        try {
          await ensureSettlementEvidence({ siteName: '청주휴게소(서울방향)', year: numYear, month: numMonth, targetYm });
        } catch (_) {}
        found = findCheongjuInvoiceFile(targetYm, type);
      }

      if (found?.fullPath && fs.existsSync(found.fullPath)) {
        return res.sendFile(found.fullPath, { etag: false, lastModified: false });
      }

      return res.status(404).json({ success: false, error: '해당 월의 청주 계산서 이미지를 찾을 수 없습니다.' });
    } catch (err) {
      console.error('[settlementRoutes] 청주 계산서 미리보기 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/cheongju-invoice-extract
   * Gemini 비전으로 해당 월 청주 계산서 이미지에서 작성일자·공급가액·약품 품목을 자동 판독
   */
  router.get('/cheongju-invoice-extract', async (req, res) => {
    try {
      const targetYm = normalizeTargetYm(req.query.targetYm);
      const type = String(req.query.type || '');
      const force = req.query.force === '1' || req.query.force === 'true';
      if (!targetYm || !['waterQuality', 'kit', 'chemical'].includes(type)) {
        return res.status(400).json({ success: false, error: '유효하지 않은 계산서 판독 요청입니다.' });
      }

      if (!findCheongjuInvoiceFile(targetYm, type)) {
        const numYear = parseInt(targetYm.slice(0, 4), 10);
        const numMonth = parseInt(targetYm.slice(4, 6), 10);
        try {
          await ensureSettlementEvidence({ siteName: '청주휴게소(서울방향)', year: numYear, month: numMonth, targetYm });
        } catch (_) {}
      }

      const result = await extractCheongjuInvoiceFields(targetYm, type, { force });
      return res.json({
        success: true,
        targetYm,
        type,
        ...result,
      });
    } catch (err) {
      console.error('[settlementRoutes] 청주 계산서 자동 판독 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/cheongju-statements-preview', (req, res) => {
    try {
      const targetYm = normalizeTargetYm(req.query.targetYm);
      const type = String(req.query.type || '');
      const keywordByType = {
        waterQuality: ['대신', '대신환경기술'],
        kit: ['케이엠', '케이엠에스'],
        chemical: ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일'],
      };
      const vendorTokens = keywordByType[type];
      if (!targetYm || !vendorTokens) {
        return res.status(400).json({ success: false, error: '유효하지 않은 명세서 미리보기 요청입니다.' });
      }

      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');

      const file = findCheongjuStatementFile(getCheongjuStatementsDir(targetYm), targetYm, vendorTokens);
      if (file) {
        return res.sendFile(file, { etag: false, lastModified: false });
      }

      return res.status(404).json({ success: false, error: '명세서 이미지를 찾을 수 없습니다.' });
    } catch (err) {
      console.error('[settlementRoutes] 청주 명세서 미리보기 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  function saveCheongjuStatementBuffer({ type, targetYm, buffer, extension = '.png', mimeType = 'image/png' }) {
    const labels = {
      waterQuality: '대신',
      kit: '케이엠',
      chemical: '에이치디이앤씨',
    };
    const label = labels[type];
    const keywordByType = {
      waterQuality: ['대신', '대신환경기술'],
      kit: ['케이엠', '케이엠에스'],
      chemical: ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일'],
    };
    const vendorTokens = keywordByType[type];
    if (!label || !targetYm || !buffer || !vendorTokens) {
      throw new Error('유효하지 않은 명세서 저장 요청입니다.');
    }

    // 새 파일 저장 전 기존 해당 거래처 명세서 파일 먼저 삭제
    const candidateDirs = getCheongjuStatementsCandidateDirs(targetYm);
    for (const dir of candidateDirs) {
      if (!dir || !fs.existsSync(dir)) continue;
      try {
        const files = fs.readdirSync(dir);
        for (const file of files) {
          if (!/\.(jpg|jpeg|png)$/i.test(file)) continue;
          const lower = file.toLowerCase();
          const matches = vendorTokens.some((token) => {
            const tokenLower = String(token).toLowerCase();
            return (
              file.startsWith(`명세서_${targetYm}_청주휴게소(서울방향) ${token}`) ||
              (file.includes(`명세서_${targetYm}`) && lower.includes(tokenLower)) ||
              (file.includes('명세서') && lower.includes(tokenLower))
            );
          });
          if (matches) {
            try {
              fs.unlinkSync(path.join(dir, file));
              console.log(`[settlementRoutes] 청주 명세서 기존 파일 삭제: ${path.join(dir, file)}`);
            } catch (_) {}
          }
        }
      } catch (_) {}
    }

    const targetDir = getCheongjuStatementsDir(targetYm);
    fs.mkdirSync(targetDir, { recursive: true });
    const fileName = `명세서_${targetYm}_청주휴게소(서울방향) ${label}${extension}`;
    fs.writeFileSync(path.join(targetDir, fileName), buffer);

    // 임시 캐시 폴더에도 동기화 복사 (Drive 단일 원본 보조)
    try {
      const cacheDir = getEvidenceCacheDir('명세서', targetYm);
      fs.writeFileSync(path.join(cacheDir, fileName), buffer);
    } catch (_) {}

    // Google Drive 월정산 폴더로 자동 업로드 (타 관리자 PC 공유)
    if (isDriveConfigured()) {
      void (async () => {
        try {
          const monthlyRoot = await getSingleSettlementRootFolder();
          if (monthlyRoot?.id) {
            const monthFolder = await getOrCreateFolder(monthlyRoot.id, targetYm);
            if (monthFolder?.id) {
              await uploadBufferToFolder({
                folderId: monthFolder.id,
                fileName,
                buffer,
                mimeType,
              });
              console.log(`[settlementRoutes] 청주 명세서 Drive 자동 전송 완료: ${fileName}`);
            }
          }
        } catch (driveErr) {
          console.warn('[settlementRoutes] 청주 명세서 Drive 전송 경고:', driveErr.message);
        }
      })();
    }

    return {
      fileName,
      previewUrl: `/api/settlement/cheongju-statements-preview?targetYm=${targetYm}&type=${type}&t=${Date.now()}`,
    };
  }

  /**
   * POST /api/settlement/cheongju-statements/:type/generate
   * 입력된 날짜·금액(또는 약품 수량/단가)을 명세서 엑셀 템플릿에 반영 후
   * 고화질 PNG 이미지를 자동 추출하여 저장 + Google Drive 동기화
   */
  router.post('/cheongju-statements/:type/generate', async (req, res) => {
    try {
      const type = String(req.params.type || '');
      const targetYm = normalizeTargetYm(req.body?.targetYm);
      if (!['waterQuality', 'kit', 'chemical'].includes(type) || !targetYm) {
        return res.status(400).json({ success: false, error: '유효하지 않은 명세서 자동 생성 요청입니다.' });
      }

      const { date, amount, bodAmount, mlssAmount, chemicalItems } = req.body || {};
      const generated = await generateCheongjuStatementPng({
        type,
        targetYm,
        date,
        amount,
        bodAmount,
        mlssAmount,
        chemicalItems,
      });

      const saved = saveCheongjuStatementBuffer({
        type,
        targetYm,
        buffer: generated.buffer,
        extension: '.png',
        mimeType: 'image/png',
      });

      return res.json({
        success: true,
        fileName: saved.fileName,
        previewUrl: saved.previewUrl,
        isoDate: generated.isoDate,
      });
    } catch (err) {
      console.error('[settlementRoutes] 청주 명세서 자동 생성 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/cheongju-statements/:type', upload.single('file'), (req, res) => {
    try {
      const type = String(req.params.type || '');
      const targetYm = normalizeTargetYm(req.body?.targetYm);
      const extension = path.extname(req.file?.originalname || '').toLowerCase();
      if (!['waterQuality', 'kit', 'chemical'].includes(type) || !targetYm || !req.file || !['.jpg', '.jpeg', '.png'].includes(extension)) {
        return res.status(400).json({ success: false, error: '유효하지 않은 명세서 저장 요청입니다.' });
      }

      const saved = saveCheongjuStatementBuffer({
        type,
        targetYm,
        buffer: req.file.buffer,
        extension,
        mimeType: req.file.mimetype || 'image/jpeg',
      });

      return res.json({
        success: true,
        fileName: saved.fileName,
        previewUrl: saved.previewUrl,
      });
    } catch (err) {
      console.error('[settlementRoutes] 청주 명세서 저장 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/cheongju-statements/:type', async (req, res) => {
    try {
      const type = String(req.params.type || '');
      const keywordByType = {
        waterQuality: ['대신', '대신환경기술'],
        kit: ['케이엠', '케이엠에스'],
        chemical: ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일'],
      };
      const vendorTokens = keywordByType[type];
      const targetYm = normalizeTargetYm(req.query.targetYm || req.body?.targetYm);
      if (!vendorTokens || !targetYm) {
        return res.status(400).json({ success: false, error: '유효하지 않은 명세서 삭제 요청입니다.' });
      }

      let deletedLocalCount = 0;
      const candidateDirs = getCheongjuStatementsCandidateDirs(targetYm);
      for (const dir of candidateDirs) {
        if (!dir || !fs.existsSync(dir)) continue;
        try {
          const files = fs.readdirSync(dir);
          for (const file of files) {
            if (!/\.(jpg|jpeg|png)$/i.test(file)) continue;
            const lower = file.toLowerCase();
            const matches = vendorTokens.some((token) => {
              const tokenLower = String(token).toLowerCase();
              return (
                file.startsWith(`명세서_${targetYm}_청주휴게소(서울방향) ${token}`) ||
                (file.includes(`명세서_${targetYm}`) && lower.includes(tokenLower)) ||
                (file.includes('명세서') && lower.includes(tokenLower))
              );
            });
            if (matches) {
              try {
                fs.unlinkSync(path.join(dir, file));
                deletedLocalCount += 1;
                console.log(`[settlementRoutes] 청주 명세서 로컬 삭제: ${path.join(dir, file)}`);
              } catch (delErr) {
                console.warn('[settlementRoutes] 청주 명세서 로컬 삭제 실패:', delErr.message);
              }
            }
          }
        } catch (_) {}
      }

      // Google Drive 월정산/{targetYm} 폴더에서도 삭제
      if (isDriveConfigured()) {
        try {
          const monthlyRoot = await getSingleSettlementRootFolder();
          if (monthlyRoot?.id) {
            const monthFolder = await findFolderInParent(monthlyRoot.id, targetYm);
            if (monthFolder?.id) {
              const driveFiles = await findAllFilesInFolder(monthFolder.id);
              for (const df of driveFiles) {
                const lower = df.name.toLowerCase();
                const matches = vendorTokens.some((token) => {
                  const tokenLower = String(token).toLowerCase();
                  return (
                    df.name.startsWith(`명세서_${targetYm}_청주휴게소(서울방향) ${token}`) ||
                    (df.name.includes(`명세서_${targetYm}`) && lower.includes(tokenLower)) ||
                    (df.name.includes('명세서') && lower.includes(tokenLower))
                  );
                });
                if (matches) {
                  try {
                    await drive.files.delete({ fileId: df.id, supportsAllDrives: true });
                    console.log(`[settlementRoutes] 청주 명세서 Drive 삭제 완료: ${df.name} (${df.id})`);
                  } catch (dErr) {
                    console.warn('[settlementRoutes] 청주 명세서 Drive 삭제 경고:', dErr.message);
                  }
                }
              }
            }
          }
        } catch (driveErr) {
          console.warn('[settlementRoutes] 청주 명세서 Drive 삭제 오류:', driveErr.message);
        }
      }

      return res.json({ success: true, deletedLocalCount });
    } catch (err) {
      console.error('[settlementRoutes] 청주 명세서 삭제 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/hongcheon/status
   * 홍천휴게소 한글 정산 증빙 이미지(청소필증, 반출사진, 계산서, 성적서) 상태 및 Drive 자동 동기화
   */
  router.get('/hongcheon/status', async (req, res) => {
    try {
      const year = parseInt(req.query.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query.month || (new Date().getMonth() + 1), 10);
      const status = await getHongcheonEvidenceStatus(year, month, { skipSync: false });
      
      const cleanCertPreview = status.cleanCert
        ? `/api/settlement/hongcheon/preview?type=cleanCert&year=${year}&month=${month}&t=${Date.now()}`
        : null;
      const sludgePhotoPreview = status.sludgePhoto
        ? `/api/settlement/hongcheon/preview?type=sludgePhoto&year=${year}&month=${month}&t=${Date.now()}`
        : null;

      return res.json({
        success: true,
        ...status,
        cleanCertPreview,
        sludgePhotoPreview,
      });
    } catch (err) {
      console.error('[settlementRoutes] hongcheon/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/hongcheon/preview
   * 홍천휴게소 증빙 이미지 미리보기 서빙 (Drive 동기화 없이 로컬 캐시에서 즉시 응답 및 캐싱 차단)
   */
  router.get('/hongcheon/preview', async (req, res) => {
    try {
      const year = parseInt(req.query.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query.month || (new Date().getMonth() + 1), 10);
      const type = String(req.query.type || '');

      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');

      const status = await getHongcheonEvidenceStatus(year, month, { skipSync: true });
      let targetFile = null;
      if (type === 'cleanCert') targetFile = status.cleanCert;
      else if (type === 'sludgePhoto') targetFile = status.sludgePhoto;
      else if (type === 'invoice') targetFile = status.invoice;

      if (targetFile && fs.existsSync(targetFile)) {
        return res.sendFile(targetFile, { etag: false, lastModified: false });
      }
      return res.status(404).json({ success: false, error: '이미지를 찾을 수 없습니다.' });
    } catch (err) {
      console.error('[settlementRoutes] hongcheon/preview 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/hongcheon/upload-evidence
   * 홍천휴게소 청소필증 또는 반출사진 업로드 저장 (즉시 로컬 저장 및 skipSync 상태 반환)
   */
  router.post('/hongcheon/upload-evidence', upload.single('file'), async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const type = String(req.body?.type || '');

      if (!req.file || !['cleanCert', 'sludgePhoto'].includes(type)) {
        return res.status(400).json({ success: false, error: '유효하지 않은 업로드 요청입니다.' });
      }

      const saveRes = saveHongcheonEvidence(year, month, type, req.file.buffer, req.file.originalname);
      const status = await getHongcheonEvidenceStatus(year, month, { skipSync: true });

      const cleanCertPreview = status.cleanCert
        ? `/api/settlement/hongcheon/preview?type=cleanCert&year=${year}&month=${month}&t=${Date.now()}`
        : null;
      const sludgePhotoPreview = status.sludgePhoto
        ? `/api/settlement/hongcheon/preview?type=sludgePhoto&year=${year}&month=${month}&t=${Date.now()}`
        : null;

      return res.json({
        success: true,
        saveRes,
        status: {
          ...status,
          cleanCertPreview,
          sludgePhotoPreview,
        },
        cleanCertPreview,
        sludgePhotoPreview,
      });
    } catch (err) {
      console.error('[settlementRoutes] hongcheon/upload-evidence 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/hongcheon-hwp
   * 홍천휴게소 한글 정산보고서 자동 생성
   */
  router.post('/generate/hongcheon-hwp', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const customInputs = req.body?.customInputs || {};

      try {
        await ensureSettlementEvidence({ siteName: '홍천휴게소(양양방향)', year, month });
        await ensureTemplateFileAsync('template_hongcheon_yangyang.hwp');
      } catch (_) {}

      console.log(`[settlementRoutes] 홍천(양양) ${year}년 ${month}월 한글 정산서 생성 요청 시작`);
      const result = await generateHongcheonHwpReport(year, month, customInputs);
      return res.json({
        success: true,
        filePath: result.savedPath,
        fileName: result.fileName,
        desktopPath: result.desktopPath,
        missing: result.missing,
        message: `[홍천(양양방향)] ${year}년 ${month}월 한글 정산보고서 생성이 완료되었습니다.`,
        ...result,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/hongcheon-hwp 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/cheongsong/status
   * 청송휴게소 계산서 4종 상태 조회 및 Drive 자동 동기화
   */
  router.get('/cheongsong/status', async (req, res) => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      try {
        await ensureSettlementEvidence({ siteName: '청송휴게소(상주방향)', year, month });
        await ensureTemplateFileAsync('template_cheongsong.hwpx');
      } catch (_) {}
      const status = await getCheongsongEvidenceStatus(year, month);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] cheongsong/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/cheongsong
   * 청송휴게소 도로공사 정산 서류(한글 HWPX) 자동 생성
   */
  router.post('/generate/cheongsong', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const customInputs = req.body?.customInputs || {};

      try {
        await ensureSettlementEvidence({ siteName: '청송휴게소(상주방향)', year, month });
        await ensureTemplateFileAsync('template_cheongsong.hwpx');
      } catch (_) {}
      console.log(`[settlementRoutes] 청송(상주) ${year}년 ${month}월 정산 한글(HWPX) 생성 요청 시작`);
      const result = await generateCheongsongHwpReport(year, month, customInputs);
      return res.json({
        success: true,
        ...result,
        message: `[청송휴게소(상주방향)] ${year}년 ${month}월 도로공사 정산 서류가 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/cheongsong 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/geumwang/status
   * 금왕휴게소 계산서 5종 및 증빙 상태 조회 (Drive 자동 동기화 포함)
   */
  router.get('/geumwang/status', async (req, res) => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      try {
        await ensureSettlementEvidence({ siteName: '금왕휴게소(평택방향)', year, month });
        await ensureTemplateFileAsync('template_geumwang.hwpx');
      } catch (_) {}
      const status = await getGeumwangEvidenceStatus(year, month);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] geumwang/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/geumwang
   * 금왕휴게소 도로공사 정산 서류(한글 HWPX) 자동 생성
   */
  router.post('/generate/geumwang', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const customInputs = req.body?.customInputs || {};

      try {
        await ensureSettlementEvidence({ siteName: '금왕휴게소(평택방향)', year, month });
        await ensureTemplateFileAsync('template_geumwang.hwpx');
      } catch (_) {}
      console.log(`[settlementRoutes] 금왕(평택) ${year}년 ${month}월 정산 한글(HWPX) 생성 요청 시작`);
      const result = await generateGeumwangHwpReport(year, month, customInputs);
      return res.json({
        success: true,
        ...result,
        message: `[금왕휴게소(평택방향)] ${year}년 ${month}월 도로공사 정산 서류가 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/geumwang 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/miryang/status
   * 밀양영남루휴게소 계산서 및 증빙 상태 조회 (Drive 자동 동기화 포함)
   */
  router.get('/miryang/status', async (req, res) => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      try {
        await ensureSettlementEvidence({ siteName: '밀양영남루휴게소(울산방향)', year, month });
        await ensureTemplateFileAsync('template_miryang.hwpx');
        await ensureTemplateFileAsync('template_miryang_sub.xlsx');
      } catch (_) {}
      const status = await getMiryangEvidenceStatus(year, month);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] miryang/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/miryang
   * 밀양영남루휴게소 도로공사 정산 서류(한글 HWPX) + 오수처리비정산(엑셀 XLSX) 일괄 자동 생성
   */
  router.post('/generate/miryang', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const customInputs = req.body?.customInputs || {};

      try {
        await ensureSettlementEvidence({ siteName: '밀양영남루휴게소(울산방향)', year, month });
        await ensureTemplateFileAsync('template_miryang.hwpx');
        await ensureTemplateFileAsync('template_miryang_sub.xlsx');
      } catch (_) {}
      console.log(`[settlementRoutes] 밀양영남루(울산) ${year}년 ${month}월 정산 (한글+엑셀) 생성 요청 시작`);
      const result = await generateMiryangAllReports(year, month, customInputs);
      return res.json({
        success: true,
        ...result,
        message: `[밀양영남루(울산)휴게소] ${year}년 ${month}월 정산 한글 서류 및 엑셀 명세서가 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/miryang 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/miryang-hwp
   * 밀양영남루휴게소 도로공사 정산 서류(한글 HWPX) 단독 생성
   */
  router.post('/generate/miryang-hwp', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const customInputs = req.body?.customInputs || {};
      const result = await generateMiryangHwpReport(year, month, customInputs);
      return res.json({ success: true, ...result, message: `[밀양영남루(울산)] ${year}년 ${month}월 한글 정산 서류 작성 완료` });
    } catch (err) {
      console.error('[settlementRoutes] generate/miryang-hwp 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/miryang-excel
   * 밀양영남루휴게소 오수처리비정산(엑셀 XLSX) 단독 생성
   */
  router.post('/generate/miryang-excel', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const result = await generateMiryangExcelReport(year, month);
      return res.json({ success: true, ...result, message: `[밀양영남루(울산)] ${year}년 ${month}월 엑셀 명세서 작성 완료` });
    } catch (err) {
      console.error('[settlementRoutes] generate/miryang-excel 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * GET /api/settlement/gochang/status (및 /gochang-seoul/status)
   * 고창고인돌(목포/서울) 계산서 및 증빙 상태 조회
   */
  const handleGochangStatus = async (req, res, defaultDir = 'mokpo') => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      const direction = req.query?.direction || defaultDir;
      try {
        await ensureSettlementEvidence({ siteName: `고창고인돌휴게소(${direction === 'mokpo' ? '목포' : '서울'}방향)`, year, month });
        await ensureTemplateFileAsync(`template_gochang_${direction}.xlsx`);
      } catch (_) {}
      const status = await getGochangEvidenceStatus(year, month, direction);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] gochang/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };
  router.get('/gochang/status', (req, res) => handleGochangStatus(req, res, 'mokpo'));
  router.get('/gochang-seoul/status', (req, res) => handleGochangStatus(req, res, 'seoul'));

  /**
   * POST /api/settlement/generate/gochang (및 /generate/gochang-seoul)
   * 고창고인돌(목포/서울) 정산서 엑셀(운영일지/증빙 포함) 자동 생성
   */
  const handleGochangGenerate = async (req, res, defaultDir = 'mokpo') => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const customInputs = req.body?.customInputs || {};
      const direction = req.body?.direction || defaultDir;

      try {
        await ensureSettlementEvidence({ siteName: `고창고인돌휴게소(${direction === 'mokpo' ? '목포' : '서울'}방향)`, year, month });
        await ensureTemplateFileAsync(`template_gochang_${direction}.xlsx`);
      } catch (_) {}
      console.log(`[settlementRoutes] 고창고인돌(${direction}) ${year}년 ${month}월 정산서(엑셀) 생성 요청`);
      const result = await generateGochangAllReports(year, month, customInputs, direction);
      return res.json({
        success: true,
        ...result,
        message: `[${result.excel?.siteName || '고창고인돌휴게소'}] ${year}년 ${month}월 정산 엑셀 파일이 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/gochang 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };
  router.post('/generate/gochang', (req, res) => handleGochangGenerate(req, res, req.body?.direction || 'mokpo'));
  router.post('/generate/gochang-seoul', (req, res) => handleGochangGenerate(req, res, 'seoul'));

  /**
   * GET /api/settlement/andong/status
   * 안동휴게소(부산방향) 계산서 및 증빙 상태 조회
   */
  router.get('/andong/status', async (req, res) => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      try {
        await ensureSettlementEvidence({ siteName: '안동휴게소(부산방향)', year, month });
        await ensureTemplateFileAsync('template_andong.hwp');
        await ensureTemplateFileAsync('template_andong_excel.xlsx');
      } catch (_) {}
      const status = await getAndongEvidenceStatus(year, month);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] andong/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/andong
   * 안동휴게소(부산방향) 정산 보고서(한글 HWP) + 정산보고서(엑셀 XLSX 증빙) 일괄 자동 생성
   */
  router.post('/generate/andong', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      try {
        await ensureSettlementEvidence({ siteName: '안동휴게소(부산방향)', year, month });
        await ensureTemplateFileAsync('template_andong.hwp');
        await ensureTemplateFileAsync('template_andong_excel.xlsx');
      } catch (_) {}
      console.log(`[settlementRoutes] 안동휴게소(부산) ${year}년 ${month}월 정산 (한글+엑셀) 생성 요청`);
      const result = await generateAndongAllReports(year, month);
      return res.json({
        success: true,
        ...result,
        message: `[안동휴게소(부산방향)] ${year}년 ${month}월 한글 정산 보고서 및 엑셀 증빙이 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/andong 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/andong-hwp
   * 안동휴게소(부산방향) 한글(HWP) 정산 보고서 단독 생성
   */
  router.post('/generate/andong-hwp', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const result = await generateAndongHwpReport(year, month);
      return res.json({ success: true, ...result, message: `[안동휴게소(부산)] ${year}년 ${month}월 한글 정산 보고서 작성 완료` });
    } catch (err) {
      console.error('[settlementRoutes] generate/andong-hwp 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/andong-excel
   * 안동휴게소(부산방향) 엑셀(XLSX) 정산 증빙 단독 생성
   */
  router.post('/generate/andong-excel', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const result = await generateAndongExcelReport(year, month);
      return res.json({ success: true, ...result, message: `[안동휴게소(부산)] ${year}년 ${month}월 엑셀 정산 증빙 작성 완료` });
    } catch (err) {
      console.error('[settlementRoutes] generate/andong-excel 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  const handleSeonsanStatus = async (req, res, defaultDir = 'changwon') => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      const direction = req.query?.direction || defaultDir;
      try {
        await ensureSettlementEvidence({ siteName: `선산휴게소(${direction === 'changwon' ? '창원' : '양평'}방향)`, year, month });
        await ensureTemplateFileAsync(`template_seonsan_${direction}.hwpx`);
      } catch (_) {}
      const status = await getSeonsanEvidenceStatus(year, month, direction);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] seonsan/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };

  const handleSeonsanGenerate = async (req, res, defaultDir = 'changwon') => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const direction = req.body?.direction || defaultDir;
      const customInputs = req.body?.customInputs || {};
      try {
        await ensureSettlementEvidence({ siteName: `선산휴게소(${direction === 'changwon' ? '창원' : '양평'}방향)`, year, month });
        await ensureTemplateFileAsync(`template_seonsan_${direction}.hwpx`);
      } catch (_) {}
      const result = await generateSeonsanHwpReport(year, month, direction, customInputs);
      return res.json({
        success: true,
        ...result,
        message: `[${result.siteName}] ${year}년 ${month}월 도로공사 정산 서류가 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/seonsan 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };

  router.get('/seonsan/status', (req, res) => handleSeonsanStatus(req, res, req.query?.direction || 'changwon'));
  router.get('/seonsan-changwon/status', (req, res) => handleSeonsanStatus(req, res, 'changwon'));
  router.get('/seonsan-yangpyeong/status', (req, res) => handleSeonsanStatus(req, res, 'yangpyeong'));
  router.post('/generate/seonsan', (req, res) => handleSeonsanGenerate(req, res, req.body?.direction || 'changwon'));
  router.post('/generate/seonsan-changwon', (req, res) => handleSeonsanGenerate(req, res, 'changwon'));
  router.post('/generate/seonsan-yangpyeong', (req, res) => handleSeonsanGenerate(req, res, 'yangpyeong'));
  router.post('/generate/seonsan-hwp', (req, res) => handleSeonsanGenerate(req, res, req.body?.direction || 'changwon'));

  const handleHoengseongStatus = async (req, res, defaultDir = 'gangneung') => {
    try {
      const year = parseInt(req.query?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.query?.month || (new Date().getMonth() + 1), 10);
      const direction = req.query?.direction || defaultDir;
      try {
        await ensureTemplateFileAsync('template_hoengseong_inflow.hwpx');
      } catch (_) {}
      const status = await getHoengseongStatus(year, month, direction);
      return res.json({ success: true, ...status });
    } catch (err) {
      console.error('[settlementRoutes] hoengseong/status 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };

  const handleHoengseongGenerate = async (req, res, defaultDir = 'gangneung') => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const direction = req.body?.direction || defaultDir;
      const customInputs = req.body?.customInputs || {};
      try {
        await Promise.all([
          ensureTemplateFileAsync('template_hoengseong_inflow.hwpx'),
          ensureTemplateFileAsync('template_hoengseong_kit_med.hwpx'),
        ]);
      } catch (_) {}
      const result = await generateHoengseongAllReports(year, month, direction, customInputs);
      return res.json({
        success: true,
        ...result,
        message: `[${result.siteName}] ${year}년 ${month}월 정산 서류(유입량 공문 + 키트·약품·일지)가 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/hoengseong 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };

  router.get('/hoengseong/status', (req, res) => handleHoengseongStatus(req, res, req.query?.direction || 'gangneung'));
  router.get('/hoengseong-gangneung/status', (req, res) => handleHoengseongStatus(req, res, 'gangneung'));
  router.get('/hoengseong-incheon/status', (req, res) => handleHoengseongStatus(req, res, 'incheon'));
  router.post('/generate/hoengseong', (req, res) => handleHoengseongGenerate(req, res, req.body?.direction || 'gangneung'));
  router.post('/generate/hoengseong-gangneung', (req, res) => handleHoengseongGenerate(req, res, 'gangneung'));
  router.post('/generate/hoengseong-incheon', (req, res) => handleHoengseongGenerate(req, res, 'incheon'));
  router.post('/generate/hoengseong-kit-med', async (req, res) => {
    try {
      const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
      const direction = req.body?.direction || 'gangneung';
      try {
        await ensureTemplateFileAsync('template_hoengseong_kit_med.hwpx');
      } catch (_) {}
      const result = await generateHoengseongKitMedReport(year, month, direction, req.body?.customInputs || {});
      return res.json({
        success: true,
        ...result,
        message: `[${result.siteName}] ${year}년 ${month}월 키트·약품·일지 HWPX가 성공적으로 작성되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] generate/hoengseong-kit-med 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/cheongju
   * 청주휴게소 정산서 한글(HWP) 파일 생성 및 전송
   */
  router.post(
    '/generate/cheongju',
    upload.fields([
      { name: 'statementWaterQuality', maxCount: 1 },
      { name: 'statementKit', maxCount: 1 },
      { name: 'statementChemical', maxCount: 1 },
    ]),
    async (req, res) => {
      let diagnosticStage = '요청 검증';
      let diagnosticTargetYm = '';
      try {
        const year = parseInt(req.body?.year || new Date().getFullYear(), 10);
        const month = parseInt(req.body?.month || (new Date().getMonth() + 1), 10);
        const targetYm = `${year}${String(month).padStart(2, '0')}`;
        diagnosticTargetYm = targetYm;
        const safeTempRoot = (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Temp')) || os.tmpdir();
        const tempDir = path.join(safeTempRoot, `osoo_cheongju_stmt_${Date.now()}`);
        fs.mkdirSync(tempDir, { recursive: true });

        diagnosticStage = '증빙자료 로컬 및 Drive 동기화';
        try {
          await ensureSettlementEvidence({ siteName: '청주휴게소(서울방향)', year, month, targetYm });
          await ensureTemplateFileAsync('template_cheongju_report.hwp');
          await ensureTemplateFileAsync('template_cheongju_daily_log.xlsm');
        } catch (syncErr) {
          console.warn('[settlementRoutes] 청주 증빙/양식 동기화 경고:', syncErr.message);
        }

        diagnosticStage = '6_명세서 저장본 확인';
        const statementsDir = getCheongjuStatementsDir(targetYm);
        const statementFiles = {
          waterQuality: findCheongjuStatementFile(statementsDir, targetYm, ['대신', '대신환경기술']),
          kit: findCheongjuStatementFile(statementsDir, targetYm, ['케이엠', '케이엠에스']),
          chemical: findCheongjuStatementFile(statementsDir, targetYm, ['에이치디이앤씨', '에이치디이엔씨', '에이치디', '에이치', '영일과학상사', '영일']),
        };
        // 드라이브/로컬에 없는 명세서는 강제 차단하지 않고 빈 양식(SKIP)으로 보존하여 안전하게 진행
        console.log('[settlementRoutes] 청주 거래명세서 확인 결과:', {
          waterQuality: statementFiles.waterQuality ? '준비됨' : '미등록(SKIP)',
          kit: statementFiles.kit ? '준비됨' : '미등록(SKIP)',
          chemical: statementFiles.chemical ? '준비됨' : '미등록(SKIP)',
        });
        const statementWorkingFiles = materializeCheongjuStatementFiles(statementFiles, tempDir);

        diagnosticStage = '기본 HWP 템플릿 확인';
        const cheongjuTemplate = getTemplateList().find((site) => site.id === 'cheongju_seoul');
        const templatePath = (cheongjuTemplate?.template ? getTemplateFilePath(cheongjuTemplate.template) : null)
          || getTemplateFilePath('template_cheongju_report.hwp')
          || getTemplateFilePath('template_cheongju_seoul.hwp');

        if (!templatePath) {
          throw new Error('청주휴게소 정산 한글 양식이 없습니다. 양식관리에서 청주휴게소(서울방향) HWP 양식을 등록해 주세요.');
        }

        diagnosticStage = 'Drive 현장 사진 준비';
        const photoSummary = await getMonthlyPhotoSummary({
          siteName: '청주휴게소(서울방향)',
          year,
          month,
          appDataPath,
        });
        const photoFiles = await materializeCheongjuPhotoFiles(photoSummary, tempDir);
        diagnosticStage = '월별운영보고서 청주 현장 조회';
        const reportSites = await getReportSiteList(year, month);
        const cheongjuSite = reportSites.find((site) => {
          const name = String(site.site_name || '').replace(/\s/g, '');
          return name.includes('청주') && name.includes('서울');
        });
        if (!cheongjuSite) {
          throw new Error('월별운영보고서 데이터에서 청주휴게소(서울방향) 현장을 찾을 수 없습니다.');
        }
        diagnosticStage = 'BigQuery 약품·키트·슬러지 원본 조회';
        const [rawMonthlyData, usageSummary] = await Promise.all([
          getMonthlyReportData(year, month, cheongjuSite.site_id),
          getMonthlyReportUsageSummary(year, month, cheongjuSite.site_id),
        ]);
        const reportData = transformToReportData(year, month, cheongjuSite.site_name, rawMonthlyData);
        diagnosticStage = 'HWP 자동화';

        console.log(`\n================== [청주 정산서 생성 진단 시작] ==================`);
        console.log(`[청주 정산서 진단] 대상: ${year}년 ${month}월 (${targetYm})`);
        console.log(`[청주 정산서 진단] 템플릿 파일: ${templatePath} (${fs.existsSync(templatePath) ? fs.statSync(templatePath).size + ' bytes' : 'NOT FOUND'})`);
        console.log(`[청주 정산서 진단] 거래명세서 3종 원본:`);
        Object.entries(statementFiles).forEach(([k, v]) => {
          console.log(`  - [${k}]: ${v} (${fs.existsSync(v) ? fs.statSync(v).size + ' bytes' : 'NOT FOUND'})`);
        });
        console.log(`[청주 정산서 진단] BigQuery 슬러지 반출일 행 수: ${(rawMonthlyData?.flowRows || []).length}건`);
        console.log(`[청주 정산서 진단] HWP 자동화 프로세스 시작...`);

        const generatedResult = await generateCheongjuHwpReport({
          year,
          month,
          statementFiles: statementWorkingFiles,
          photoFiles,
          usageSummary,
          reportData,
          flowRows: rawMonthlyData.flowRows,
          site: cheongjuSite,
          templatePath,
        });

        const finalFilePath = typeof generatedResult === 'string' ? generatedResult : generatedResult.filePath;
        const fileName = (typeof generatedResult === 'object' && generatedResult.fileName)
          ? generatedResult.fileName
          : path.basename(finalFilePath);

        console.log(`[청주 정산서 진단] HWP 파일 생성 완료!`);
        console.log(`  - 최종 파일 경로: ${finalFilePath}`);
        console.log(`  - 파일 크기: ${fs.existsSync(finalFilePath) ? fs.statSync(finalFilePath).size + ' bytes' : 'NOT FOUND'}`);
        console.log(`================== [청주 정산서 생성 진단 완료] ==================\n`);

        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_) {}

        return res.json({
          success: true,
          filePath: finalFilePath,
          desktopPath: generatedResult?.desktopPath || null,
          fileName,
          message: `[청주(서울방향)] ${year}년 ${month}월 정산 보고서 한글 파일 생성이 완료되었습니다.`,
        });
      } catch (err) {
        const logPath = writeCheongjuPreflightFailureLog(diagnosticTargetYm, diagnosticStage, err);
        console.error(`\n[청주 정산서 진단 ERROR] 단계: [${diagnosticStage}] 실패:`, err.message);
        console.error(`[청주 정산서 진단 ERROR] 사전점검 실패 로그: ${logPath}`);
        res.status(500).json({ success: false, error: `${err.message} 로그: ${logPath}` });
      }
    }
  );

  /**
   * POST /api/settlement/generate/jukam-busan
   * 죽암휴게소(부산방향) 정산서 엑셀(XLS) 파일 자동 생성
   */
  router.post('/generate/jukam-busan', async (req, res) => {
    try {
      const year = parseInt(req.body.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body.month || (new Date().getMonth() + 1), 10);

      try {
        await ensureSettlementEvidence({ siteName: '죽암휴게소(부산방향)', year, month });
        await ensureTemplateFileAsync('template_jukam_busan.xls');
      } catch (_) {}
      console.log(`[settlementRoutes] 죽암(부산) ${year}년 ${month}월 정산 엑셀 생성 요청 시작`);
      const result = await generateJukamBusanExcelReport({
        year,
        month,
      });

      return res.json({
        success: true,
        filePath: result.filePath,
        fileName: result.fileName,
        targetYm: result.targetYm,
        message: `[죽암(부산방향)] ${year}년 ${month}월 정산 엑셀 파일 생성이 완료되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] 죽암(부산) 정산서 생성 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/cheonan-busan
   * 천안휴게소(부산방향) 정산서 엑셀(XLSX) 파일 자동 생성
   */
  router.post('/generate/cheonan-busan', async (req, res) => {
    try {
      const year = parseInt(req.body.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body.month || (new Date().getMonth() + 1), 10);

      try {
        await ensureSettlementEvidence({ siteName: '천안휴게소(부산방향)', year, month });
        await ensureTemplateFileAsync('template_cheonan_busan.xlsx');
      } catch (_) {}
      console.log(`[settlementRoutes] 천안(부산) ${year}년 ${month}월 정산 엑셀 생성 요청 시작`);
      const result = await generateCheonanBusanExcelReport({
        year,
        month,
      });

      return res.json({
        success: true,
        filePath: result.filePath,
        fileName: result.fileName,
        targetYm: result.targetYm,
        message: `[천안(부산방향)] ${year}년 ${month}월 정산 엑셀 파일 생성이 완료되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] 천안(부산) 정산서 생성 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/jukam-seoul
   * 죽암휴게소(서울방향) 정산서 엑셀(XLS) 파일 자동 생성
   */
  router.post('/generate/jukam-seoul', async (req, res) => {
    try {
      const year = parseInt(req.body.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body.month || (new Date().getMonth() + 1), 10);

      try {
        await ensureSettlementEvidence({ siteName: '죽암휴게소(서울방향)', year, month });
        await ensureTemplateFileAsync('template_jukam_seoul.xls');
      } catch (_) {}
      console.log(`[settlementRoutes] 죽암(서울) ${year}년 ${month}월 정산 엑셀 생성 요청 시작`);
      const result = await generateJukamSeoulExcelReport({
        year,
        month,
      });

      return res.json({
        success: true,
        filePath: result.filePath,
        fileName: result.fileName,
        targetYm: result.targetYm,
        message: `[죽암(서울방향)] ${year}년 ${month}월 정산 엑셀 파일 생성이 완료되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] 죽암(서울) 정산서 생성 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/settlement/generate/hongcheon-excel
   * 홍천휴게소(양양방향) 정산서 엑셀(XLSX) 파일 자동 생성
   */
  router.post('/generate/hongcheon-excel', async (req, res) => {
    try {
      const year = parseInt(req.body.year || new Date().getFullYear(), 10);
      const month = parseInt(req.body.month || (new Date().getMonth() + 1), 10);

      try {
        await ensureSettlementEvidence({ siteName: '홍천휴게소(양양방향)', year, month });
        await ensureTemplateFileAsync('template_hongcheon_yangyang.xlsx');
      } catch (_) {}

      console.log(`[settlementRoutes] 홍천(양양) ${year}년 ${month}월 정산 엑셀 생성 요청 시작`);
      const result = await generateHongcheonExcelReport(year, month);

      return res.json({
        success: true,
        filePath: result.savedPath,
        fileName: result.fileName,
        desktopPath: result.desktopPath,
        message: `[홍천(양양방향)] ${year}년 ${month}월 정산 엑셀 파일 생성이 완료되었습니다.`,
      });
    } catch (err) {
      console.error('[settlementRoutes] 홍천(양양) 정산 엑셀 생성 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });



  const handleDocDownloadRequest = async (req, res) => {
    try {
      const targetYm = normalizeTargetYm(req.query.targetYm || req.body?.targetYm);
      const startYm = normalizeTargetYm(req.query.startYm || req.body?.startYm || targetYm);
      const endYm = normalizeTargetYm(req.query.endYm || req.body?.endYm || startYm || targetYm);
      const rawTargetYms = req.body?.targetYms || req.query.targetYms;
      const targetYms = Array.isArray(rawTargetYms)
        ? rawTargetYms.map(normalizeTargetYm).filter(Boolean)
        : [];
      if (!targetYm && !startYm && targetYms.length === 0) {
        return res.status(400).json({ success: false, error: '대상 연월은 YYYYMM 형식이어야 합니다.' });
      }

      const docType = String(
        req.query.docType
        || req.query.documentType
        || req.body?.docType
        || req.body?.documentType
        || 'invoice'
      ).trim();

      let rawSites = req.body?.sites !== undefined ? req.body.sites : req.query.sites;
      let sites = [];
      if (Array.isArray(rawSites)) {
        sites = rawSites;
      } else if (typeof rawSites === 'string' && rawSites.trim()) {
        try {
          if (rawSites.trim().startsWith('[')) {
            sites = JSON.parse(rawSites);
          } else {
            sites = rawSites.split(',').map((s) => s.trim()).filter(Boolean);
          }
        } catch (_) {
          sites = rawSites.split(',').map((s) => s.trim()).filter(Boolean);
        }
      }

      const format = String(req.query.format || req.body?.format || 'auto').trim();
      const result = await downloadSettlementDocs({ docType, targetYm: targetYm || startYm, startYm, endYm, targetYms, sites, format });

      if (!result.success) {
        return res.status(404).json(result);
      }

      if (result.mode === 'json') {
        return res.json(result);
      }

      if (result.mode === 'single') {
        res.setHeader('Content-Type', result.mimeType || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`);
        return res.send(result.buffer);
      }

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.archiveName)}`);
      return res.send(result.buffer);
    } catch (err) {
      console.error('[settlementRoutes] 계산서/입금표 다운로드 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  };

  router.get('/drive-folder-download', handleDocDownloadRequest);
  router.post('/drive-folder-download', handleDocDownloadRequest);
  router.post('/download-selected', handleDocDownloadRequest);

  // ROI 영구 설정 조회 (AppData JSON 파일 기반)
  router.get('/roi-config', (req, res) => {
    try {
      const configPath = path.join(appDataPath || os.tmpdir(), 'settlement-roi-config.json');
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf8');
        const config = JSON.parse(raw);
        return res.json({ success: true, config });
      }
      return res.json({ success: true, config: null });
    } catch (err) {
      console.error('[settlementRoutes] ROI 설정 조회 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // ROI 영구 설정 저장 (AppData JSON 파일 기반)
  router.post('/roi-config', (req, res) => {
    try {
      const configPath = path.join(appDataPath || os.tmpdir(), 'settlement-roi-config.json');
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify(req.body, null, 2), 'utf8');
      return res.json({ success: true, config: req.body });
    } catch (err) {
      console.error('[settlementRoutes] ROI 설정 저장 오류:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
};

function normalizeTargetYm(value) {
  const targetYm = String(value || '').replace(/[^0-9]/g, '');
  return /^\d{6}$/.test(targetYm) ? targetYm : '';
}

function getCheongjuStatementsCandidateDirs(targetYm) {
  const desktopDirs = getDesktopDirectories();
  const dirs = [];
  for (const d of desktopDirs) {
    dirs.push(path.join(d, '월정산', '청주마감자료', targetYm, '6_명세서'));
    dirs.push(path.join(d, '월정산', '청주마감자료', targetYm));
  }
  dirs.push(getEvidenceCacheDir('명세서', targetYm));
  return [...new Set(dirs)];
}

function getCheongjuStatementsDir(targetYm) {
  const dirs = getCheongjuStatementsCandidateDirs(targetYm);
  for (const d of dirs) {
    if (fs.existsSync(d)) return d;
  }
  const desktopDirs = getDesktopDirectories();
  return path.join(desktopDirs[0] || os.homedir(), '월정산', '청주마감자료', targetYm, '6_명세서');
}

function findCheongjuStatementFile(statementsDir, targetYm, vendor) {
  const candidateDirs = [
    ...(statementsDir ? (Array.isArray(statementsDir) ? statementsDir : [statementsDir]) : []),
    ...getCheongjuStatementsCandidateDirs(targetYm),
  ];
  const uniqueDirs = [...new Set(candidateDirs)];
  const vendorTokens = Array.isArray(vendor) ? vendor : [vendor];
  const matchedFiles = [];
  const seenPaths = new Set();

  for (const dir of uniqueDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { continue; }

    for (const name of files) {
      if (!/\.(jpg|jpeg|png)$/i.test(name)) continue;
      const lower = name.toLowerCase();
      const isMatch = vendorTokens.some((token) => {
        const tokenLower = String(token).toLowerCase();
        return (
          name.startsWith(`명세서_${targetYm}_청주휴게소(서울방향) ${token}`) ||
          (name.includes(`명세서_${targetYm}`) && lower.includes(tokenLower)) ||
          (name.includes('명세서') && lower.includes(tokenLower))
        );
      });
      if (isMatch) {
        const fullPath = path.join(dir, name);
        if (!seenPaths.has(fullPath)) {
          seenPaths.add(fullPath);
          try {
            const stat = fs.statSync(fullPath);
            matchedFiles.push({ fullPath, mtimeMs: stat.mtimeMs });
          } catch (_) {}
        }
      }
    }
  }

  if (matchedFiles.length === 0) return null;
  matchedFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matchedFiles[0].fullPath;
}

function writeCheongjuPreflightFailureLog(targetYm, stage, error) {
  const appDataRoot = process.env.APP_DATA_PATH
    || path.join(process.env.APPDATA || os.homedir(), 'Osoo_Admin_App');
  const logDir = path.join(appDataRoot, 'logs', 'cheongju-hwp');
  fs.mkdirSync(logDir, { recursive: true });
  const safeTargetYm = /^\d{6}$/.test(targetYm) ? targetYm : 'unknown';
  const logPath = path.join(logDir, `${safeTargetYm}_${new Date().toISOString().replace(/[:.]/g, '-')}_preflight-error.log`);
  const content = [
    `RUN FAILED BEFORE HWP AUTOMATION`,
    `Stage: ${stage}`,
    `Error: ${error?.stack || error?.message || String(error)}`,
    '',
  ].join('\n');
  fs.writeFileSync(logPath, content, 'utf8');
  return logPath;
}

async function findSettlementMonthlyFolder(targetYm) {
  if (!isDriveConfigured()) return null;
  const monthlyRoot = await getSingleSettlementRootFolder();
  return monthlyRoot ? findFolderInParent(monthlyRoot.id, targetYm) : null;
}

async function uploadSettlementFilesToDrive(localFolder, targetYm, fileNames) {
  if (!isDriveConfigured() || !Array.isArray(fileNames) || fileNames.length === 0) return;
  const monthlyRoot = await getSingleSettlementRootFolder();
  if (!monthlyRoot?.id) return;

  // 단일 월정산 루트(monthlyRoot.id) 직하위에 YYYYMM 폴더를 1회만 확정 생성/조회하여 중복 폴더 원천 차단
  const targetFolder = await getOrCreateFolder(monthlyRoot.id, targetYm);
  if (!targetFolder?.id) return;

  for (const fileName of fileNames) {
    const sourcePath = path.join(localFolder, fileName);
    if (!fs.existsSync(sourcePath)) continue;

    const ext = path.extname(fileName).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : ext === '.pdf' ? 'application/pdf' : 'image/jpeg';
    await uploadBufferToFolder({
      folderId: targetFolder.id,
      fileName,
      buffer: fs.readFileSync(sourcePath),
      mimeType,
    });
  }
  console.log(`[settlementRoutes] Drive 월정산 전송 완료: 월정산/${targetYm} (${fileNames.length}개 파일)`);
}

async function materializeCheongjuPhotoFiles(summary, tempDir) {
  const categories = {
    cleaningCertificates: summary.cleaningCertificates?.files || [],
    testPhotos: summary.testPhotos?.files || [],
    sludgePhotos: summary.sludgePhotos?.files || [],
    medicineInPhotos: summary.medicineInPhotos?.files || [],
    kitInPhotos: summary.kitInPhotos?.files || [],
  };
  const result = {};
  const documentNamePattern = /명세서|계산서|입금표|매출계산서/i;
  const certSizes = new Set();

  for (const [category, files] of Object.entries(categories)) {
    result[category] = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (documentNamePattern.test(file.name || '')) continue;
      // 슬러지 사진인데 파일명에 '필증'/'영수증'이 들어간 파일은 제외
      if (category === 'sludgePhotos' && (/필증|영수증/i.test(file.name || ''))) continue;

      const extension = path.extname(file.name || '') || '.jpg';
      const targetPath = path.join(tempDir, `${category}_${index + 1}${extension}`);

      try {
        if (file.localPath && fs.existsSync(file.localPath)) {
          fs.copyFileSync(file.localPath, targetPath);
        } else if (file.driveFileId) {
          fs.writeFileSync(targetPath, await downloadDriveFileBuffer(file.driveFileId));
        } else {
          continue;
        }

        const size = fs.statSync(targetPath).size;
        // 청소필증 파일 크기 기록
        if (category === 'cleaningCertificates') {
          certSizes.add(size);
        } else if (category === 'sludgePhotos' && certSizes.has(size)) {
          // 청소필증과 크기(bytes)가 완벽히 동일한 오분류 파일은 슬러지 사진에서 제외
          console.log(`[settlementRoutes] 슬러지 사진 중 청소필증과 동일한 크기(${size} bytes)의 파일 제외: ${file.name}`);
          try { fs.unlinkSync(targetPath); } catch (_) {}
          continue;
        }

        result[category].push(targetPath);
      } catch (err) {
        console.warn(`[settlementRoutes] 청주 ${category} 증빙 준비 실패 (${file.name}):`, err.message);
      }
    }
  }

  return result;
}

function materializeCheongjuStatementFiles(statementFiles, tempDir) {
  const result = {};
  for (const [type, sourcePath] of Object.entries(statementFiles || {})) {
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      result[type] = null;
      continue;
    }
    const extension = path.extname(sourcePath || '') || '.jpg';
    const targetPath = path.join(tempDir, `statement_${type}${extension}`);
    try {
      fs.copyFileSync(sourcePath, targetPath);
      result[type] = targetPath;
    } catch (_) {
      result[type] = null;
    }
  }
  return result;
}
