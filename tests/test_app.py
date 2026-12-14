import app


class FakeThread:
    def __init__(self, target, args, daemon):
        self.target = target
        self.args = args
        self.daemon = daemon
        self.started = False

    def start(self):
        self.started = True


def test_main_disables_uvicorn_console_logging(monkeypatch):
    calls = {}
    thread = {}

    def capture_run(application, **kwargs):
        calls["application"] = application
        calls.update(kwargs)

    def capture_thread(**kwargs):
        thread.update(kwargs)
        return FakeThread(**kwargs)

    monkeypatch.setenv("BBOTBAY_PORT", "18765")
    monkeypatch.setattr(app.uvicorn, "run", capture_run)
    monkeypatch.setattr(app.threading, "Thread", capture_thread)

    app.main()

    assert calls["host"] == "127.0.0.1"
    assert calls["port"] == 18765
    assert calls["log_config"] is None
    assert calls["log_level"] is None
    assert calls["access_log"] is False
    assert calls["application"] is app.application
    assert thread["daemon"] is True


def test_main_rejects_invalid_port(monkeypatch):
    errors = []
    monkeypatch.setenv("BBOTBAY_PORT", "70000")
    monkeypatch.setattr(app, "_show_error", errors.append)
    monkeypatch.setattr(app.uvicorn, "run", lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError()))

    app.main()

    assert errors and "valid TCP port" in errors[0]
