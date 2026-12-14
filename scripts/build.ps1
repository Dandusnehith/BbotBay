$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
python -m pip install --upgrade -r requirements.txt
python -m pytest tests -v
if (-not (Test-Path ".venv")) {
    python -m venv .venv
}
Write-Host "Development build validated. Package with PyInstaller in a future release build."
