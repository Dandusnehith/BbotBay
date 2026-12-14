$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
python -m pip install -r requirements.txt
python -m pytest tests -v
python -m PyInstaller --name BbotBay --noconsole --onefile --workpath "build\release" --distpath dist --add-data "static;static" app.py
if (-not (Test-Path "dist\BbotBay.exe")) {
    throw "PyInstaller completed without producing dist\BbotBay.exe."
}
Write-Host "Release executable created at dist\BbotBay.exe"
