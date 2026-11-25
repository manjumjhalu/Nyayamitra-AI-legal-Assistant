# Sets up the isolated OpenNyAI legal NER worker (Python 3.10, spaCy 3.2, CPU torch).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\setup-ner.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$ner = Join-Path $root "services\ner"
Set-Location $ner

if (-not (Test-Path ".venv")) { uv venv --python 3.10 .venv }
uv sync

# The published wheel is named "en_legal_ner_trf-any-py3-none-any.whl" (no version), which pip/uv reject.
# meta.json declares version 3.2.0, so we download it and rename it to a valid PEP 427 filename.
$cache = Join-Path $root "data\wheels"
New-Item -ItemType Directory -Force $cache | Out-Null
$whl = Join-Path $cache "en_legal_ner_trf-3.2.0-py3-none-any.whl"
if (-not (Test-Path $whl)) {
    Write-Host "Downloading en_legal_ner_trf (~447 MB) from huggingface.co/opennyaiorg ..."
    curl.exe -L --fail -o "$whl.part" "https://huggingface.co/opennyaiorg/en_legal_ner_trf/resolve/main/en_legal_ner_trf-any-py3-none-any.whl"
    Move-Item "$whl.part" $whl
}
uv pip install --python .venv\Scripts\python.exe --no-deps $whl
.venv\Scripts\python.exe -c "import spacy; n=spacy.load('en_legal_ner_trf'); d=n('Section 302 of the IPC was invoked by the High Court of Karnataka on 12 March 2021.'); print([(e.text,e.label_) for e in d.ents])"
