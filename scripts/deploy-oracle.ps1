param(
  [Parameter(Mandatory = $true)]
  [string]$HostIp,

  [Parameter(Mandatory = $true)]
  [string]$KeyPath,

  [string]$User = "ubuntu"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

if (-not (Test-Path $KeyPath)) {
  throw "SSH anahtar dosyasi bulunamadi: $KeyPath"
}
if (-not (Test-Path ".env")) {
  throw ".env dosyasi bulunamadi!"
}

$SshOpts = @("-i", $KeyPath, "-o", "StrictHostKeyChecking=accept-new")
$Target = "$User@$HostIp"

Write-Host "==> [1/4] Kurulum dosyasi, .env, store.json ve logolar Oracle VM'e aktariliyor..." -ForegroundColor Cyan
& scp @SshOpts "deploy/oracle-setup.sh" "${Target}:/tmp/oracle-setup.sh"
if ($LASTEXITCODE -ne 0) { throw "oracle-setup.sh gonderilemedi." }

& scp @SshOpts ".env" "${Target}:/tmp/sat-env"
if ($LASTEXITCODE -ne 0) { throw ".env gonderilemedi." }

if (Test-Path "data\store.json") {
  & scp @SshOpts "data\store.json" "${Target}:/tmp/sat-store.json"
  if ($LASTEXITCODE -ne 0) { throw "store.json gonderilemedi." }
}

$TempAppTar = Join-Path $env:TEMP "sat-app.tar.gz"
if (Test-Path $TempAppTar) { Remove-Item $TempAppTar -Force }
$AppItems = @("src", "public", "assets", "package.json")
if (Test-Path "package-lock.json") { $AppItems += "package-lock.json" }
& tar.exe -czf $TempAppTar @AppItems
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $TempAppTar)) { throw "sat-app.tar.gz olusturulamadi." }
& scp @SshOpts $TempAppTar "${Target}:/tmp/sat-app.tar.gz"
Remove-Item $TempAppTar -Force -ErrorAction SilentlyContinue
if ($LASTEXITCODE -ne 0) { throw "sat-app.tar.gz gonderilemedi." }

$TempTar = Join-Path $env:TEMP "sat-logos.tar.gz"
if (Test-Path "data\logos") {
  if (Test-Path $TempTar) { Remove-Item $TempTar -Force }
  & tar.exe -czf $TempTar -C "data\logos" .
  if ($LASTEXITCODE -eq 0 -and (Test-Path $TempTar)) {
    & scp @SshOpts $TempTar "${Target}:/tmp/sat-logos.tar.gz"
    Remove-Item $TempTar -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "==> [2/4] Sunucu uzerinde kurulum calistiriliyor (Node 22 + Caddy + systemd)..." -ForegroundColor Cyan
& ssh @SshOpts $Target "sed -i 's/\r$//' /tmp/oracle-setup.sh && sudo bash /tmp/oracle-setup.sh $HostIp"
if ($LASTEXITCODE -ne 0) { throw "oracle-setup.sh basarisiz oldu." }

$BackendUrl = "https://$($HostIp.Replace('.', '-')).sslip.io"
Write-Host "==> [3/4] wrangler.jsonc guncelleniyor -> $BackendUrl" -ForegroundColor Cyan
$WranglerPath = Join-Path $ProjectRoot "wrangler.jsonc"
$WranglerContent = Get-Content $WranglerPath -Raw -Encoding UTF8
$UpdatedWrangler = [regex]::Replace($WranglerContent, '"BACKEND_URL"\s*:\s*"[^"]*"', "`"BACKEND_URL`": `"$BackendUrl`"")
[System.IO.File]::WriteAllText($WranglerPath, $UpdatedWrangler, [System.Text.UTF8Encoding]::new($false))

& npx.cmd --yes wrangler deploy
if ($LASTEXITCODE -ne 0) { throw "wrangler deploy basarisiz oldu." }

Write-Host "==> [4/4] Canli Worker kontrol ediliyor (Sertifika hazirlanirken 15 sn bekleyebilir)..." -ForegroundColor Cyan
$Verified = $false
for ($i = 1; $i -le 6; $i++) {
  try {
    $resp = Invoke-RestMethod -Uri "https://orkunxl.proje1.workers.dev/api/overlay/state" -TimeoutSec 10
    if ($resp.ok -eq $true) {
      Write-Host "BASARILI! 7/24 Oracle Cloud backend yayinda: https://orkunxl.proje1.workers.dev" -ForegroundColor Green
      $Verified = $true
      break
    }
  } catch {
    Start-Sleep -Seconds 5
  }
}

if (-not $Verified) {
  Write-Warning "Sunucu kuruldu ancak SSL sertifikasi henuz tamamlaniyor olabilir. 30 sn sonra tekrar test edin: https://orkunxl.proje1.workers.dev/api/overlay/state"
}
