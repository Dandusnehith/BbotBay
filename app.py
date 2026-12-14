import os
import socket
import threading
import webbrowser
from urllib.error import URLError
from urllib.request import urlopen

import uvicorn
from backend import app as application


HOST = "127.0.0.1"
DEFAULT_PORT = 8765


def _show_error(message: str) -> None:
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, message, "BbotBay", 0x10)
    except (AttributeError, OSError):
        print(message)


def _open_when_ready(url: str) -> None:
    health_url = f"{url}/api/health"
    for _ in range(60):
        try:
            with urlopen(health_url, timeout=1):
                webbrowser.open(url)
                return
        except (OSError, URLError):
            threading.Event().wait(0.5)


def main() -> None:
    try:
        port = int(os.environ.get("BBOTBAY_PORT", DEFAULT_PORT))
        if not 1 <= port <= 65535:
            raise ValueError
    except ValueError:
        _show_error("BBOTBAY_PORT must be a valid TCP port between 1 and 65535.")
        return

    url = f"http://{HOST}:{port}"
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind((HOST, port))
    except OSError:
        try:
            with urlopen(f"{url}/api/health", timeout=1):
                webbrowser.open(url)
                return
        except (OSError, URLError):
            _show_error(f"BbotBay cannot start because port {port} is already in use.\n\nSet BBOTBAY_PORT to another available port and try again.")
            return

    threading.Thread(target=_open_when_ready, args=(url,), daemon=True).start()
    uvicorn.run(
        application,
        host=HOST,
        port=port,
        log_config=None,
        log_level=None,
        access_log=False,
    )


if __name__ == "__main__":
    main()