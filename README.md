# BbotBay

![BbotBay logo](static/brand.svg)

BbotBay is a local-first AI and browser workspace for authorized website testing, content planning, and creative organization.

![BbotBay dashboard](docs/bbotbay-dashboard.png)

## Features

- Real-time local dashboard for backend, Ollama, and Edge browser status
- Local Ollama chat with model discovery
- One-page Microsoft Edge testing with clean browser shutdown
- SQLite-backed video reference library
- Content planning board with editable items and checklists
- Local task center for URL and project checks
- Searchable activity logs with JSON export
- Persistent appearance, AI, browser, and storage settings
- Database backups

## Safety

BbotBay does not implement artificial engagement generation, repeated YouTube playback, fake accounts, CAPTCHA bypass, proxy rotation, or analytics manipulation. Browser tests open one supplied page once. Use BbotBay only on websites you own or are authorized to test.

## Run on Windows

```powershell
python -m pip install -r requirements.txt
python app.py
```

The app is available at `http://127.0.0.1:8765`. The backend binds only to localhost.
For a packaged Windows executable, run `.\scripts\build.ps1`; the result is `dist\BbotBay.exe`.

## Microsoft Edge

The application searches for Microsoft Edge and EdgeDriver automatically. If discovery fails, open **Settings -> Browser** and configure the executable paths manually.

## Ollama

Install and run Ollama locally, then open **Settings -> AI & Ollama**. The default endpoint is `http://127.0.0.1:11434`. Select a model from the detected local list.

No paid API key is required for local Ollama functionality.

## Data

Application data is stored locally in `data/bbotbay.db`. Database backups are created in `data/backups`. The repository excludes databases and runtime logs.

## Tests

```powershell
python -m pytest tests -v
```

## Technology

- Python 3.11+
- FastAPI
- SQLite
- Selenium 4
- HTML, CSS, and JavaScript

## Studio

Created by Dandusnehith at DS_DEX_DEV Studios.
