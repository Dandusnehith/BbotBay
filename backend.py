from __future__ import annotations

import asyncio
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from selenium import webdriver
from selenium.webdriver.edge.options import Options as EdgeOptions
from selenium.webdriver.edge.service import Service as EdgeService

APP_NAME = "BbotBay"
APP_VERSION = "1.0.0"
ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
if getattr(sys, "frozen", False):
    DATA_DIR = Path(os.getenv("BBOTBAY_DATA_DIR", Path(os.getenv("APPDATA", Path.home())) / "BbotBay" / "data"))
else:
    DATA_DIR = Path(os.getenv("BBOTBAY_DATA_DIR", ROOT / "data"))
DB_PATH = DATA_DIR / "bbotbay.db"
DATA_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title=f"{APP_NAME} Backend", version=APP_VERSION)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db() -> sqlite3.Connection:
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    return con


def init_db() -> None:
    with db() as con:
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS videos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                url TEXT NOT NULL,
                description TEXT DEFAULT '',
                category TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS content_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                description TEXT DEFAULT '',
                tags TEXT DEFAULT '',
                status TEXT DEFAULT 'Idea',
                notes TEXT DEFAULT '',
                publish_date TEXT DEFAULT '',
                checklist TEXT DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                status TEXT DEFAULT 'queued',
                progress INTEGER DEFAULT 0,
                result TEXT DEFAULT '',
                error TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL,
                severity TEXT NOT NULL,
                description TEXT NOT NULL,
                task_id INTEGER,
                success INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS conversations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                messages TEXT NOT NULL,
                model TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )
        defaults = {
            "theme": "dark",
            "accent": "#7d8ba6",
            "animations": "true",
            "scale": "100",
            "ollama_endpoint": "http://127.0.0.1:11434",
            "ollama_model": "",
            "edge_path": "",
            "driver_path": "",
        }
        for key, value in defaults.items():
            con.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (key, value))
        con.execute(
            "UPDATE settings SET value = ? WHERE key = 'accent' AND value = ?",
            ("#7d8ba6", "#8d7cff"),
        )
        con.execute(
            "UPDATE settings SET value = ? WHERE key = 'accent' AND value IN (?, ?)",
            ("#7d8ba6", "#c9ced1", "#45a89d"),
        )


init_db()


def add_log(category: str, severity: str, description: str, success: bool = True, task_id: int | None = None) -> None:
    with db() as con:
        con.execute(
            "INSERT INTO logs(category, severity, description, task_id, success, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (category, severity, description, task_id, int(success), utc_now()),
        )


def get_setting(key: str, default: str = "") -> str:
    with db() as con:
        row = con.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def set_setting(key: str, value: str) -> None:
    with db() as con:
        con.execute(
            "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )


def valid_http_url(value: str) -> bool:
    try:
        parsed = urlparse(value)
        return parsed.scheme in {"http", "https"} and bool(parsed.netloc)
    except Exception:
        return False


class VideoInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    url: str = Field(min_length=1, max_length=2048)
    description: str = ""
    category: str = ""
    notes: str = ""


class ContentInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = ""
    tags: str = ""
    status: str = "Idea"
    notes: str = ""
    publish_date: str = ""
    checklist: list[str] = Field(default_factory=list)


class ChatInput(BaseModel):
    message: str = Field(min_length=1, max_length=20000)
    model: str = ""
    conversation_id: int | None = None


class BrowserInput(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


class SettingsInput(BaseModel):
    values: dict[str, str]


class WorkspaceSnapshot(BaseModel):
    schema_version: Literal[1] = 1
    videos: list[VideoInput] = Field(max_length=1000)
    content_items: list[ContentInput] = Field(max_length=1000)


@app.middleware("http")
async def local_only_and_security(request: Request, call_next):
    host = request.client.host if request.client else ""
    if host not in {"127.0.0.1", "::1", "testclient"}:
        raise HTTPException(status_code=403, detail="BbotBay accepts local connections only.")
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"name": APP_NAME, "version": APP_VERSION, "status": "ready", "time": utc_now()}


@app.get("/api/workspace/export")
def export_workspace() -> dict[str, Any]:
    with db() as con:
        videos = [dict(row) for row in con.execute("SELECT * FROM videos ORDER BY id")]
        content_items = [dict(row) for row in con.execute("SELECT * FROM content_items ORDER BY id")]
    for item in content_items:
        try:
            item["checklist"] = json.loads(item["checklist"])
        except (TypeError, json.JSONDecodeError):
            raise HTTPException(status_code=500, detail="A saved content checklist could not be read.")
    return {
        "schema_version": 1,
        "videos": videos,
        "content_items": content_items,
    }


@app.post("/api/workspace/import")
def import_workspace(snapshot: WorkspaceSnapshot) -> dict[str, int]:
    now = utc_now()
    with db() as con:
        con.execute("DELETE FROM videos")
        con.execute("DELETE FROM content_items")
        for video in snapshot.videos:
            if not valid_http_url(video.url):
                raise HTTPException(status_code=422, detail="A saved video URL is invalid.")
            con.execute(
                "INSERT INTO videos(title, url, description, category, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (video.title, video.url, video.description, video.category, video.notes, now, now),
            )
        for item in snapshot.content_items:
            con.execute(
                "INSERT INTO content_items(title, description, tags, status, notes, publish_date, checklist, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (item.title, item.description, item.tags, item.status, item.notes, item.publish_date, json.dumps(item.checklist), now, now),
            )
    add_log("Cloud backup", "success", "Restored a workspace backup.")
    return {"videos": len(snapshot.videos), "content_items": len(snapshot.content_items)}


@app.get("/api/supabase/config")
def supabase_config() -> dict[str, Any]:
    url = os.getenv("SUPABASE_URL", "https://uyzcezmuqbyepcewmjmy.supabase.co").rstrip("/")
    publishable_key = os.getenv(
        "SUPABASE_PUBLISHABLE_KEY",
        "sb_publishable_kaBe-YRfuxJA6F1ZyyfzhQ_YT2vaFkN",
    )
    captcha_site_key = os.getenv("SUPABASE_CAPTCHA_SITE_KEY", "").strip()
    parsed = urlparse(url)
    valid_url = parsed.scheme == "https" and bool(parsed.netloc)
    valid_key = publishable_key.startswith("sb_publishable_")
    configured = valid_url and valid_key
    return {
        "configured": configured,
        "url": url if configured else "",
        "publishable_key": publishable_key if configured else "",
        "captcha_site_key": captcha_site_key if configured else "",
    }


@app.get("/api/dashboard")
def dashboard() -> dict[str, Any]:
    with db() as con:
        video_count = con.execute("SELECT COUNT(*) AS n FROM videos").fetchone()["n"]
        content_count = con.execute("SELECT COUNT(*) AS n FROM content_items").fetchone()["n"]
        task_count = con.execute("SELECT COUNT(*) AS n FROM tasks").fetchone()["n"]
        recent = [dict(row) for row in con.execute("SELECT * FROM logs ORDER BY id DESC LIMIT 8")]
    ollama = ollama_status()
    browser = browser_status()
    return {
        "backend": "ready",
        "ollama": ollama,
        "browser": browser,
        "counts": {"videos": video_count, "content": content_count, "tasks": task_count},
        "recent": recent,
        "app_version": APP_VERSION,
    }


def find_edge() -> str:
    configured = get_setting("edge_path")
    if configured and Path(configured).exists():
        return configured
    candidates = [
        os.getenv("PROGRAMFILES(X86)", "") + r"\Microsoft\Edge\Application\msedge.exe",
        os.getenv("PROGRAMFILES", "") + r"\Microsoft\Edge\Application\msedge.exe",
        os.getenv("LOCALAPPDATA", "") + r"\Microsoft\Edge\Application\msedge.exe",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return ""


def find_driver() -> str:
    configured = get_setting("driver_path")
    if configured and Path(configured).exists():
        return configured
    candidates = [
        ROOT / "driver" / "msedgedriver.exe",
        Path(os.getenv("LOCALAPPDATA", "")) / "Microsoft" / "Edge" / "Application" / "msedgedriver.exe",
    ]
    for candidate in candidates:
        if candidate and candidate.exists():
            return str(candidate)
    return ""


def browser_status() -> dict[str, Any]:
    edge = find_edge()
    driver = find_driver()
    edge_version = ""
    if edge:
        try:
            result = subprocess.run([edge, "--version"], capture_output=True, text=True, timeout=10)
            edge_version = (result.stdout or result.stderr).strip()
        except Exception:
            edge_version = ""
    return {
        "edge_found": bool(edge),
        "edge_path": edge,
        "edge_version": edge_version,
        "driver_found": bool(driver),
        "driver_path": driver,
        "compatible": bool(edge and driver),
    }


@app.get("/api/browser/status")
def api_browser_status() -> dict[str, Any]:
    return browser_status()


@app.post("/api/browser/test")
def browser_test(payload: BrowserInput) -> dict[str, Any]:
    if not valid_http_url(payload.url):
        raise HTTPException(status_code=422, detail="Enter a valid HTTP or HTTPS URL.")
    status = browser_status()
    if not status["compatible"]:
        add_log("Browser", "error", "Browser test could not start because Edge or EdgeDriver was not found.", False)
        raise HTTPException(status_code=503, detail="Microsoft Edge or EdgeDriver was not found. Configure both paths in Settings.")
    driver = None
    try:
        options = EdgeOptions()
        options.binary_location = status["edge_path"]
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")
        service = EdgeService(executable_path=status["driver_path"])
        driver = webdriver.Edge(service=service, options=options)
        driver.set_page_load_timeout(30)
        driver.get(payload.url)
        time.sleep(0.5)
        result = {
            "loaded": True,
            "url": driver.current_url,
            "title": driver.title,
            "status_code": "available",
        }
        add_log("Browser", "success", f"Loaded an authorized test page: {payload.url}")
        return result
    except Exception as exc:
        add_log("Browser", "error", f"Browser test failed: {type(exc).__name__}: {str(exc)[:300]}", False)
        raise HTTPException(status_code=500, detail=f"Browser test failed: {type(exc).__name__}")
    finally:
        if driver is not None:
            try:
                driver.quit()
            except Exception:
                pass


def ollama_status() -> dict[str, Any]:
    endpoint = get_setting("ollama_endpoint", "http://127.0.0.1:11434").rstrip("/")
    try:
        response = httpx.get(f"{endpoint}/api/tags", timeout=2.0)
        response.raise_for_status()
        payload = response.json()
        models = [model["name"] for model in payload.get("models", [])]
        return {"running": True, "endpoint": endpoint, "models": models, "selected": get_setting("ollama_model")}
    except Exception as exc:
        return {"running": False, "endpoint": endpoint, "models": [], "selected": get_setting("ollama_model"), "error": type(exc).__name__}


@app.get("/api/ai/status")
def ai_status() -> dict[str, Any]:
    return ollama_status()


@app.post("/api/ai/chat")
def ai_chat(payload: ChatInput) -> dict[str, Any]:
    status = ollama_status()
    if not status["running"]:
        raise HTTPException(status_code=503, detail="Ollama is not reachable. Start Ollama or update the endpoint in Settings.")
    model = payload.model or get_setting("ollama_model")
    if not model:
        if len(status["models"]) == 1:
            model = status["models"][0]
        elif status["models"]:
            raise HTTPException(status_code=409, detail="Choose an Ollama model before sending a message.")
        else:
            raise HTTPException(status_code=404, detail="No Ollama models are installed.")
    set_setting("ollama_model", model)
    endpoint = get_setting("ollama_endpoint", "http://127.0.0.1:11434").rstrip("/")
    system = (
        "You are BbotBay Assistant, a local AI assistant for the BbotBay Windows application. "
        "Help with browser testing, URL organization, content planning, task management, and application use. "
        "Never encourage engagement manipulation or actions that violate a website's terms."
    )
    try:
        response = httpx.post(
            f"{endpoint}/api/chat",
            json={"model": model, "stream": False, "messages": [{"role": "system", "content": system}, {"role": "user", "content": payload.message}]},
            timeout=120.0,
        )
        response.raise_for_status()
        answer = response.json().get("message", {}).get("content", "").strip()
        if not answer:
            raise HTTPException(status_code=502, detail="Ollama returned an empty response.")
        add_log("AI", "success", f"Ollama completed a chat request with model {model}.")
        return {"answer": answer, "model": model}
    except HTTPException:
        raise
    except Exception as exc:
        add_log("AI", "error", f"Ollama chat failed: {type(exc).__name__}", False)
        raise HTTPException(status_code=502, detail=f"Ollama request failed: {type(exc).__name__}")


@app.get("/api/videos")
def list_videos(search: str = "", category: str = "") -> list[dict[str, Any]]:
    with db() as con:
        rows = con.execute(
            "SELECT * FROM videos WHERE (? = '' OR title LIKE '%' || ? || '%' OR url LIKE '%' || ? || '%' OR notes LIKE '%' || ? || '%') AND (? = '' OR category = ?) ORDER BY id DESC",
            (search, search, search, search, category, category),
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/videos")
def create_video(payload: VideoInput) -> dict[str, Any]:
    if not valid_http_url(payload.url):
        raise HTTPException(status_code=422, detail="Enter a valid HTTP or HTTPS URL.")
    now = utc_now()
    with db() as con:
        cursor = con.execute(
            "INSERT INTO videos(title, url, description, category, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (payload.title, payload.url, payload.description, payload.category, payload.notes, now, now),
        )
        row = con.execute("SELECT * FROM videos WHERE id = ?", (cursor.lastrowid,)).fetchone()
    add_log("Video Library", "success", f"Added video entry: {payload.title}")
    return dict(row)


@app.put("/api/videos/{video_id}")
def update_video(video_id: int, payload: VideoInput) -> dict[str, Any]:
    if not valid_http_url(payload.url):
        raise HTTPException(status_code=422, detail="Enter a valid HTTP or HTTPS URL.")
    with db() as con:
        cursor = con.execute(
            "UPDATE videos SET title=?, url=?, description=?, category=?, notes=?, updated_at=? WHERE id=?",
            (payload.title, payload.url, payload.description, payload.category, payload.notes, utc_now(), video_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Video entry not found.")
        row = con.execute("SELECT * FROM videos WHERE id=?", (video_id,)).fetchone()
    add_log("Video Library", "success", f"Updated video entry: {payload.title}")
    return dict(row)


@app.delete("/api/videos/{video_id}")
def delete_video(video_id: int) -> dict[str, bool]:
    with db() as con:
        row = con.execute("SELECT title FROM videos WHERE id=?", (video_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Video entry not found.")
        con.execute("DELETE FROM videos WHERE id=?", (video_id,))
    add_log("Video Library", "success", f"Deleted video entry: {row['title']}")
    return {"deleted": True}


@app.get("/api/content")
def list_content() -> list[dict[str, Any]]:
    with db() as con:
        rows = con.execute("SELECT * FROM content_items ORDER BY id DESC").fetchall()
    return [dict(row) for row in rows]


@app.post("/api/content")
def create_content(payload: ContentInput) -> dict[str, Any]:
    now = utc_now()
    with db() as con:
        cursor = con.execute(
            "INSERT INTO content_items(title, description, tags, status, notes, publish_date, checklist, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (payload.title, payload.description, payload.tags, payload.status, payload.notes, payload.publish_date, json.dumps(payload.checklist), now, now),
        )
        row = con.execute("SELECT * FROM content_items WHERE id=?", (cursor.lastrowid,)).fetchone()
    add_log("Content Planner", "success", f"Created content plan: {payload.title}")
    return dict(row)


@app.put("/api/content/{item_id}")
def update_content(item_id: int, payload: ContentInput) -> dict[str, Any]:
    with db() as con:
        cursor = con.execute(
            "UPDATE content_items SET title=?, description=?, tags=?, status=?, notes=?, publish_date=?, checklist=?, updated_at=? WHERE id=?",
            (payload.title, payload.description, payload.tags, payload.status, payload.notes, payload.publish_date, json.dumps(payload.checklist), utc_now(), item_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Content item not found.")
        row = con.execute("SELECT * FROM content_items WHERE id=?", (item_id,)).fetchone()
    add_log("Content Planner", "success", f"Updated content plan: {payload.title}")
    return dict(row)


@app.delete("/api/content/{item_id}")
def delete_content(item_id: int) -> dict[str, bool]:
    with db() as con:
        row = con.execute("SELECT title FROM content_items WHERE id=?", (item_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Content item not found.")
        con.execute("DELETE FROM content_items WHERE id=?", (item_id,))
    add_log("Content Planner", "success", f"Deleted content plan: {row['title']}")
    return {"deleted": True}


@app.get("/api/tasks")
def list_tasks() -> list[dict[str, Any]]:
    with db() as con:
        rows = con.execute("SELECT * FROM tasks ORDER BY id DESC").fetchall()
    return [dict(row) for row in rows]


@app.post("/api/tasks")
def create_task(payload: dict[str, str]) -> dict[str, Any]:
    name = payload.get("name", "").strip()
    kind = payload.get("kind", "url_check").strip()
    target = payload.get("target", "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="Task name is required.")
    if kind not in {"url_check", "local_project"}:
        raise HTTPException(status_code=422, detail="Unsupported task type.")
    if kind == "url_check" and not valid_http_url(target):
        raise HTTPException(status_code=422, detail="Enter a valid HTTP or HTTPS URL.")
    now = utc_now()
    with db() as con:
        cursor = con.execute(
            "INSERT INTO tasks(name, kind, status, progress, result, error, created_at, updated_at) VALUES (?, ?, 'running', 10, '', '', ?, ?)",
            (name, kind, now, now),
        )
        task_id = cursor.lastrowid

    def run_task() -> None:
        try:
            if kind == "url_check":
                response = httpx.get(target, timeout=20.0, follow_redirects=True)
                result = json.dumps({"status": response.status_code, "url": str(response.url), "content_type": response.headers.get("content-type", "")})
            else:
                path = Path(target)
                exists = path.exists()
                result = json.dumps({"path": str(path), "exists": exists, "is_directory": path.is_dir() if exists else False})
            with db() as con:
                con.execute("UPDATE tasks SET status='completed', progress=100, result=?, updated_at=? WHERE id=?", (result, utc_now(), task_id))
            add_log("Task Center", "success", f"Completed task: {name}", True, task_id)
        except Exception as exc:
            with db() as con:
                con.execute("UPDATE tasks SET status='failed', progress=100, error=?, updated_at=? WHERE id=?", (type(exc).__name__, utc_now(), task_id))
            add_log("Task Center", "error", f"Task failed: {name}", False, task_id)

    threading.Thread(target=run_task, daemon=True).start()
    with db() as con:
        row = con.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    add_log("Task Center", "info", f"Started task: {name}", True, task_id)
    return dict(row)


@app.get("/api/logs")
def list_logs(search: str = "", severity: str = "") -> list[dict[str, Any]]:
    with db() as con:
        rows = con.execute(
            "SELECT * FROM logs WHERE (? = '' OR category LIKE '%' || ? || '%' OR description LIKE '%' || ? || '%') AND (? = '' OR severity = ?) ORDER BY id DESC",
            (search, search, search, severity, severity),
        ).fetchall()
    return [dict(row) for row in rows]


@app.delete("/api/logs")
def clear_logs() -> dict[str, bool]:
    with db() as con:
        con.execute("DELETE FROM logs")
    return {"cleared": True}


@app.get("/api/settings")
def get_settings() -> dict[str, str]:
    with db() as con:
        rows = con.execute("SELECT key, value FROM settings").fetchall()
    return {row["key"]: row["value"] for row in rows}


@app.post("/api/settings")
def save_settings(payload: SettingsInput) -> dict[str, str]:
    allowed = {"theme", "accent", "animations", "scale", "ollama_endpoint", "ollama_model", "edge_path", "driver_path"}
    for key, value in payload.values.items():
        if key in allowed:
            set_setting(key, value[:2048])
    add_log("Settings", "success", "Application settings saved.")
    return get_settings()


@app.post("/api/settings/backup")
def backup_settings() -> dict[str, str]:
    backups = DATA_DIR / "backups"
    backups.mkdir(parents=True, exist_ok=True)
    destination = backups / f"bbotbay-{datetime.now().strftime('%Y%m%d-%H%M%S')}.db"
    shutil.copy2(DB_PATH, destination)
    add_log("Settings", "success", f"Created database backup: {destination.name}")
    return {"path": str(destination)}


@app.get("/api/analytics/status")
def analytics_status() -> dict[str, Any]:
    return {
        "youtube_api": "not_configured",
        "message": "Authorized YouTube Analytics is unavailable until an OAuth configuration is added locally.",
    }


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


@app.get("/")
def index() -> FileResponse:
    return FileResponse(ROOT / "static" / "index.html")

