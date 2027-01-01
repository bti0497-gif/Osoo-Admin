param(
  [Parameter(Mandatory = $true)]
  [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$raw = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
$cfg = $raw | ConvertFrom-Json

$excel = $null
$wb = $null
try {
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excel.ScreenUpdating = $true

  $wb = $excel.Workbooks.Open($cfg.workFile, 0, $false)

  # 셀 값 반영
  foreach ($op in $cfg.writes) {
    $targetWs = $wb.Worksheets.Item([string]$op.sheet)
    $cell = $targetWs.Range([string]$op.cell)
    if ($op.kind -eq 'date') {
      $cell.Value2 = [DateTime]::ParseExact([string]$op.value, 'yyyy-MM-dd', [System.Globalization.CultureInfo]::InvariantCulture)
    } elseif ($op.kind -eq 'number') {
      $cell.Value2 = [double]$op.value
    } else {
      $cell.Value2 = [string]$op.value
    }
  }

  $excel.CalculateFull()

  $exportWs = $wb.Worksheets.Item([string]$cfg.exportSheet)
  $exportWs.Activate() | Out-Null

  # 페이지 나누기 워터마크('1 페이지') 및 눈금선 제거
  try {
    $excel.ActiveWindow.View = 1
    $excel.ActiveWindow.DisplayGridlines = $false
    $excel.ActiveWindow.Zoom = 150
  } catch {}

  $rng = $exportWs.Range([string]$cfg.exportRange)

  $saved = $false
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      [System.Windows.Forms.Clipboard]::Clear()
    } catch {}

    $appearance = if ($attempt -le 2) { 1 } else { 2 }
    $rng.CopyPicture($appearance, 2) | Out-Null
    Start-Sleep -Milliseconds (160 * $attempt)

    $img = $null
    try {
      $img = [System.Windows.Forms.Clipboard]::GetImage()
    } catch {}

    if ($img -and $img.Width -gt 40 -and $img.Height -gt 40) {
      $outDir = [System.IO.Path]::GetDirectoryName($cfg.outPng)
      if ($outDir -and -not (Test-Path $outDir)) {
        New-Item -ItemType Directory -Force -Path $outDir | Out-Null
      }
      $img.Save($cfg.outPng, [System.Drawing.Imaging.ImageFormat]::Png)
      $w = $img.Width
      $h = $img.Height
      $img.Dispose()
      Write-Output "EXPORT_OK:$w`x$h"
      $saved = $true
      break
    }
    if ($img) { $img.Dispose() }
  }

  if (-not $saved) {
    throw "Excel 범위 이미지 추출에 실패했습니다 ($($cfg.exportSheet)!$($cfg.exportRange))."
  }
} finally {
  if ($wb) {
    try { $wb.Close($false) | Out-Null } catch {}
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null } catch {}
  }
  if ($excel) {
    try { $excel.Quit() | Out-Null } catch {}
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null } catch {}
  }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
