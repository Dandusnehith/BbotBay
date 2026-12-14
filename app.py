import threading
import webbrowser

import uvicorn


def main() -> None:
    threading.Timer(1.2, lambda: webbrowser.open("http://127.0.0.1:8765")).start()
    uvicorn.run("backend:app", host="127.0.0.1", port=8765, log_level="info")


if __name__ == "__main__":
    main()