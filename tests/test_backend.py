from fastapi.testclient import TestClient

import backend


client = TestClient(backend.app)


def test_health() -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["name"] == "BbotBay"
    assert payload["status"] == "ready"


def test_brand_asset_is_served() -> None:
    response = client.get("/static/brand.svg")
    assert response.status_code == 200
    assert "<svg" in response.text


def test_previous_brand_accent_migrates_to_new_neutral_accent() -> None:
    backend.set_setting("accent", "#45a89d")
    backend.init_db()
    assert backend.get_setting("accent") == "#7d8ba6"


def test_cloud_backup_round_trip_is_validated(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(backend, "DB_PATH", tmp_path / "workspace.db")
    backend.init_db()
    snapshot = {
        "schema_version": 1,
        "videos": [{"title": "Reference", "url": "https://example.com"}],
        "content_items": [{"title": "Launch plan", "checklist": ["Outline"]}],
    }

    response = client.post("/api/workspace/import", json=snapshot)
    assert response.status_code == 200
    assert response.json() == {"videos": 1, "content_items": 1}
    exported = client.get("/api/workspace/export")
    assert exported.status_code == 200
    assert exported.json()["videos"][0]["title"] == "Reference"
    assert exported.json()["content_items"][0]["checklist"] == ["Outline"]

    invalid = {**snapshot, "videos": [{"title": "Invalid", "url": "javascript:alert(1)"}]}
    rejected = client.post("/api/workspace/import", json=invalid)
    assert rejected.status_code == 422
    assert client.get("/api/workspace/export").json()["videos"][0]["title"] == "Reference"


def test_supabase_config_never_exposes_a_secret_key(monkeypatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", "https://project.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_secret_not_for_browsers")
    monkeypatch.setenv("SUPABASE_CAPTCHA_SITE_KEY", "site-key")
    monkeypatch.setenv("SUPABASE_CAPTCHA_SECRET_KEY", "never-return-this")

    response = client.get("/api/supabase/config")
    assert response.status_code == 200
    assert response.json() == {
        "configured": False,
        "url": "",
        "publishable_key": "",
        "captcha_site_key": "",
    }


def test_supabase_config_exposes_only_the_public_captcha_site_key(monkeypatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", "https://project.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_public-key")
    monkeypatch.setenv("SUPABASE_CAPTCHA_SITE_KEY", "public-site-key")
    monkeypatch.setenv("SUPABASE_CAPTCHA_SECRET_KEY", "never-return-this")

    response = client.get("/api/supabase/config")

    assert response.status_code == 200
    assert response.json() == {
        "configured": True,
        "url": "https://project.supabase.co",
        "publishable_key": "sb_publishable_public-key",
        "captcha_site_key": "public-site-key",
    }


def test_dashboard() -> None:
    response = client.get("/api/dashboard")
    assert response.status_code == 200
    payload = response.json()
    assert payload["backend"] == "ready"
    assert "counts" in payload
    assert "browser" in payload
    assert "ollama" in payload


def test_video_crud_and_url_validation() -> None:
    response = client.post("/api/videos", json={"title": "Test reference", "url": "https://example.com", "category": "Education"})
    assert response.status_code == 200
    video_id = response.json()["id"]
    listed = client.get("/api/videos").json()
    assert any(item["id"] == video_id for item in listed)
    updated = client.put(f"/api/videos/{video_id}", json={"title": "Updated reference", "url": "https://example.com/docs", "category": "Development"})
    assert updated.status_code == 200
    deleted = client.delete(f"/api/videos/{video_id}")
    assert deleted.status_code == 200
    invalid = client.post("/api/videos", json={"title": "Invalid", "url": "javascript:alert(1)"})
    assert invalid.status_code == 422


def test_settings_persistence() -> None:
    response = client.post("/api/settings", json={"values": {"theme": "light", "accent": "#8d7cff"}})
    assert response.status_code == 200
    settings = client.get("/api/settings").json()
    assert settings["theme"] == "light"
    assert settings["accent"] == "#8d7cff"


def test_browser_status() -> None:
    response = client.get("/api/browser/status")
    assert response.status_code == 200
    payload = response.json()
    assert "edge_found" in payload
    assert "driver_found" in payload
    assert "compatible" in payload


def test_content_planner_crud() -> None:
    response = client.post("/api/content", json={"title": "Test plan", "description": "Test description", "tags": "test", "status": "Idea", "checklist": ["Outline"]})
    assert response.status_code == 200
    item_id = response.json()["id"]
    updated = client.put(f"/api/content/{item_id}", json={"title": "Updated plan", "description": "Updated", "tags": "test", "status": "Draft", "checklist": ["Outline", "Review"]})
    assert updated.status_code == 200
    deleted = client.delete(f"/api/content/{item_id}")
    assert deleted.status_code == 200


def test_task_validation() -> None:
    invalid_url = client.post("/api/tasks", json={"name": "Invalid", "kind": "url_check", "target": "not-a-url"})
    assert invalid_url.status_code == 422
    invalid_kind = client.post("/api/tasks", json={"name": "Invalid", "kind": "engagement", "target": "https://example.com"})
    assert invalid_kind.status_code == 422
