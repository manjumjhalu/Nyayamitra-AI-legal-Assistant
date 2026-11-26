# NyayaMitra 2.0 one-click launcher.
# Checks every requirement, installs what is missing, then starts the whole stack and opens the browser.
# Normally run through start-nyayamitra.bat (double-click). Options:
#   -CheckOnly   only report what is present/missing; install and start nothing
#   -Rebuild     force a rebuild of the web app and API
#   -NoBrowser   don't open the browser at the end
param([switch]$CheckOnly, [switch]$Rebuild, [switch]$NoBrowser)
# "Continue", not "Stop": in Windows PowerShell 5.1, tools that print progress/warnings to stderr (uv, npm,
# paddle) would otherwise abort the script. Failures are detected through $LASTEXITCODE instead.
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$script:problems = @()

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Yellow }
function Ok($m)   { Write-Host "  [OK]  $m" -ForegroundColor Green }
function Info($m) { Write-Host "  ...   $m" -ForegroundColor Gray }
function Warn($m) { Write-Host "  [!]   $m" -ForegroundColor DarkYellow }
function Bad($m)  { Write-Host "  [X]   $m" -ForegroundColor Red; $script:problems += $m }
function Die($m)  { Write-Host "`n  [X]  $m" -ForegroundColor Red; exit 1 }
function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }
function Port-Up([int]$p) { [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }
function Winget-Install([string]$id, [string]$name) {
  if (-not (Has winget)) { Die "$name is missing and winget is not available. Install $name manually, then run this again." }
  Info "Installing $name with winget (approve the Windows prompt if one appears)..."
  winget install --id $id -e --accept-package-agreements --accept-source-agreements --silent --disable-interactivity
  Refresh-Path
}
function Native-Ok([string]$exe, [string[]]$argv) {
  # runs a program silently and returns $true when it exits with code 0
  if (-not (Test-Path $exe)) { return $false }
  & $exe @argv *> $null
  return ($LASTEXITCODE -eq 0)
}
function Need-Install([string]$what) {
  if ($CheckOnly) { Bad "$what (missing; would be installed)"; return $false }
  return $true
}
function Env-Value([string]$key, [string]$default) {
  if (Test-Path "$root\.env") {
    $line = Get-Content "$root\.env" | Where-Object { $_ -match "^\s*$key\s*=" } | Select-Object -First 1
    if ($line) { $v = ($line -split "=", 2)[1].Trim(); if ($v) { return $v } }
  }
  return $default
}

Write-Host ""
Write-Host "  NyayaMitra 2.0  -  Legal Intelligence" -ForegroundColor Yellow
Write-Host "  $root" -ForegroundColor DarkGray

# ---------------------------------------------------------------- already running?
if (-not $CheckOnly -and (Port-Up 4000)) {
  try {
    $h = Invoke-RestMethod http://127.0.0.1:4000/api/health -TimeoutSec 10
    if ($h.ok) {
      Ok "NyayaMitra is already running at http://localhost:4000"
      if (-not $NoBrowser) { Start-Process "http://localhost:4000" }
      exit 0
    }
  } catch { Warn "Port 4000 is busy but the API is not answering; restarting the stack." ; & "$root\scripts\stop.ps1" | Out-Null }
}

# ---------------------------------------------------------------- 1. system
Step "1/9  System"
$os = Get-CimInstance Win32_OperatingSystem
$ramGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
if ($ramGb -lt 12) { Warn "RAM ${ramGb} GB: 16 GB recommended (models may be slow)" } else { Ok "RAM ${ramGb} GB" }
$drive = (Get-Item $root).PSDrive
$freeGb = [math]::Round((Get-PSDrive $drive.Name).Free / 1GB, 1)
if ($freeGb -lt 15) { Warn "Only ${freeGb} GB free on $($drive.Name): (first-time setup downloads ~10 GB)" } else { Ok "Disk: ${freeGb} GB free on $($drive.Name):" }
if (Has nvidia-smi) {
  $gpu = (nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>$null | Select-Object -First 1)
  Ok "GPU: $gpu"
} else { Warn "No NVIDIA GPU detected: the LLM will run on CPU (much slower)" }

# ---------------------------------------------------------------- 2. Node.js
Step "2/9  Node.js"
$nodeOk = $false
if (Has node) { $v = (node --version).TrimStart("v"); if ([int]($v.Split(".")[0]) -ge 20) { $nodeOk = $true; Ok "Node.js $v" } else { Warn "Node.js $v is too old (need 20+)" } }
if (-not $nodeOk -and (Need-Install "Node.js 20+")) { Winget-Install "OpenJS.NodeJS.LTS" "Node.js LTS"; if (-not (Has node)) { Die "Node.js still not found. Close this window and run the launcher again (PATH refresh)." }; Ok "Node.js $(node --version)" }

# ---------------------------------------------------------------- 3. uv + Python
Step "3/9  Python (uv)"
if (Has uv) { Ok "uv $((uv --version).Split(' ')[1])" }
elseif (Need-Install "uv (Python manager)") { Winget-Install "astral-sh.uv" "uv"; if (-not (Has uv)) { Die "uv still not found. Close this window and run the launcher again." }; Ok "uv installed" }
if (Has uv) {
  $pys = (uv python list --only-installed 2>$null) -join "`n"
  foreach ($ver in "3.11", "3.10") {
    if ($pys -match "cpython-$([regex]::Escape($ver))\.") { Ok "Python $ver" }
    elseif (Need-Install "Python $ver") { Info "Installing Python $ver with uv..."; uv python install $ver; Ok "Python $ver installed" }
  }
}

# ---------------------------------------------------------------- 4. Ollama
Step "4/9  Ollama (local LLM runtime)"
$ollamaExe = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
if (-not (Test-Path $ollamaExe) -and (Has ollama)) { $ollamaExe = (Get-Command ollama).Source }
if (Test-Path $ollamaExe) { Ok "Ollama found" }
elseif (Need-Install "Ollama") { Winget-Install "Ollama.Ollama" "Ollama"; if (-not (Test-Path $ollamaExe)) { $ollamaExe = (Get-Command ollama -ErrorAction SilentlyContinue).Source }; if (-not $ollamaExe) { Die "Ollama still not found after install." }; Ok "Ollama installed" }

# ---------------------------------------------------------------- 5. configuration
Step "5/9  Configuration (.env)"
if (Test-Path "$root\.env") { Ok ".env present" }
elseif (Need-Install ".env with generated secrets") {
  Copy-Item "$root\.env.example" "$root\.env"
  node -e "const c=require('crypto'),f=require('fs');let s=f.readFileSync('.env','utf8');const r=(n)=>c.randomBytes(n).toString('hex');s=s.replace(/^JWT_ACCESS_SECRET=.*$/m,'JWT_ACCESS_SECRET='+r(48)).replace(/^JWT_REFRESH_SECRET=.*$/m,'JWT_REFRESH_SECRET='+r(48)).replace(/^INTERNAL_SERVICE_TOKEN=.*$/m,'INTERNAL_SERVICE_TOKEN='+r(32)).replace(/^STORAGE_ENCRYPTION_KEY=.*$/m,'STORAGE_ENCRYPTION_KEY='+r(32));f.writeFileSync('.env',s)"
  Ok ".env created with fresh secrets (add INDIANKANOON_API_TOKEN to enable Indian Kanoon)"
}
if ((Env-Value "INDIANKANOON_API_TOKEN" "") -eq "") { Warn "INDIANKANOON_API_TOKEN not set in .env: Indian Kanoon search will be disabled" } else { Ok "Indian Kanoon token configured" }

# ---------------------------------------------------------------- 6. MongoDB + Python environments
Step "6/9  Database and AI environments"
if (Test-Path "$root\tools\mongodb\bin\mongod.exe") { Ok "MongoDB (portable)" }
elseif (Need-Install "MongoDB (portable, ~950 MB)") { & "$root\scripts\setup-mongodb.ps1"; Ok "MongoDB installed" }

$aiPy = "$root\services\ai\.venv\Scripts\python.exe"
$aiCheck = "import fastapi, chromadb, sentence_transformers, paddleocr, pymupdf, torch"
$aiOk = Native-Ok $aiPy @("-c", $aiCheck)
if ($aiOk) { Ok "AI service environment (Python 3.11)" }
elseif (Need-Install "AI service Python packages (~3 GB)") {
  Info "Installing AI service packages (PyTorch CUDA, PaddleOCR, ChromaDB...). This takes a while the first time."
  uv sync --project "$root\services\ai" --extra dev --extra paddle
  if ($LASTEXITCODE -ne 0) { Die "AI service package install failed (see messages above)." }
  Ok "AI service environment ready"
}

$nerPy = "$root\services\ner\.venv\Scripts\python.exe"
$nerOk = Native-Ok $nerPy @("-c", "import spacy, en_legal_ner_trf")
if ($nerOk) { Ok "Legal NER environment (OpenNyAI en_legal_ner_trf)" }
elseif (Need-Install "Legal NER environment + OpenNyAI model (~450 MB)") { & "$root\scripts\setup-ner.ps1"; Ok "Legal NER ready" }

# ---------------------------------------------------------------- 7. npm packages + build
Step "7/9  Web app and API packages"
foreach ($app in "api", "web") {
  if (Test-Path "$root\apps\$app\node_modules") { Ok "apps/$app packages" }
  elseif (Need-Install "apps/$app npm packages") { Info "npm install for apps/$app..."; npm --prefix "$root\apps\$app" ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { Die "npm install failed for apps/$app" }; Ok "apps/$app packages installed" }
}
function Newest([string[]]$paths) { ($paths | Where-Object { Test-Path $_ } | ForEach-Object { Get-ChildItem $_ -Recurse -File } | Measure-Object LastWriteTime -Maximum).Maximum }
$needBuild = $Rebuild
foreach ($pair in @(@("$root\apps\web\src", "$root\apps\web\dist\index.html"), @("$root\apps\api\src", "$root\apps\api\dist\server.js"))) {
  if (-not (Test-Path $pair[1])) { $needBuild = $true }
  elseif ((Newest @($pair[0])) -gt (Get-Item $pair[1]).LastWriteTime) { $needBuild = $true }
}
if ($needBuild) { if ($CheckOnly) { Warn "Build is out of date (would rebuild)" } else { Info "Source changed since last build: rebuilding..."; npm --prefix "$root\apps\web" run build | Out-Null; npm --prefix "$root\apps\api" run build | Out-Null; Ok "Built web app and API" } }
else { Ok "Build is up to date" }

# ---------------------------------------------------------------- 8. models
Step "8/9  AI models"
if (-not (Port-Up 11434)) { if ($CheckOnly) { Info "Ollama not running (would start)" } else { Start-Process $ollamaExe -ArgumentList "serve" -WindowStyle Hidden; $t = 0; while (-not (Port-Up 11434) -and $t -lt 30) { Start-Sleep 1; $t++ } } }
$llm = Env-Value "LLM_MODEL" "llama3.1:latest"
$haveModels = @()
try { $haveModels = (Invoke-RestMethod http://127.0.0.1:11434/api/tags -TimeoutSec 10).models.name } catch { }
if ($haveModels -contains $llm) { Ok "LLM $llm" }
elseif (Need-Install "LLM $llm (~4.9 GB download)") { Info "Downloading $llm with Ollama..."; & $ollamaExe pull $llm; if ($LASTEXITCODE -ne 0) { Die "Could not download $llm" }; Ok "LLM $llm downloaded" }
$embed = Env-Value "EMBED_MODEL" "bhavyagiri/InLegal-Sbert"
if (Test-Path $aiPy) {
  $hf = "$env:USERPROFILE\.cache\huggingface\hub\models--$($embed -replace '/', '--')"
  if (Test-Path $hf) { Ok "Embedding model $embed" }
  elseif (Need-Install "embedding model $embed (~440 MB)") {
    Info "Downloading $embed..."
    $env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"
    & $aiPy -c "from sentence_transformers import SentenceTransformer as S; m=S('$embed'); print('dim', m.get_sentence_embedding_dimension())"
    Ok "Embedding model ready"
  }
}

if ($CheckOnly) {
  Step "Check complete"
  if ($script:problems.Count -eq 0) { Ok "Everything is installed. Run start-nyayamitra.bat to start." } else { Warn "$($script:problems.Count) item(s) missing; start-nyayamitra.bat would install them." }
  exit 0
}

# ---------------------------------------------------------------- 9. start
Step "9/9  Starting NyayaMitra"
& "$root\scripts\start-prod.ps1" -SkipBuild
if (-not (Test-Path "$root\data\DEV_CREDENTIALS.local.md")) { Info "Creating local admin/advocate logins..."; npm --prefix "$root\apps\api" run seed | Out-Null }

Info "Waiting for the AI models to finish loading..."
$ready = $false
for ($i = 0; $i -lt 90; $i++) {
  try { $h = Invoke-RestMethod http://127.0.0.1:4000/api/health -TimeoutSec 10; if ($h.ai.ready) { $ready = $true; break } } catch { }
  Start-Sleep 2
}
if ($ready) {
  Ok "AI service ready  (LLM $($h.ai.llm.model), NER $(if ($h.ai.ner.ok) {'online'} else {'OFFLINE'}), OCR $($h.ai.ocr.primary), $($h.ai.vectors.public_legal + $h.ai.vectors.private_legal) indexed passages)"
} else { Warn "AI service is still loading; open 'AI Model Status' (admin) in the app to watch it." }

Write-Host ""
Write-Host "  NyayaMitra is running:  http://localhost:4000" -ForegroundColor Green
Write-Host "  Local logins:           data\DEV_CREDENTIALS.local.md" -ForegroundColor Gray
Write-Host "  Real model checks:      'AI Model Status' page (admin login)" -ForegroundColor Gray
Write-Host "  To stop everything:     double-click stop-nyayamitra.bat" -ForegroundColor Gray
if (-not $NoBrowser) { Start-Process "http://localhost:4000" }
exit 0
