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


def test_old_neutral_accent_migrates_to_brand_color() -> None:
    backend.set_setting("accent", "#c9ced1")
    backend.init_db()
    assert backend.get_setting("accent") == "#45a89d"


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
