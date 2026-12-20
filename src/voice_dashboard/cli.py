"""`uv run voice-dashboard`: build data if needed, start dct serve and the voice page."""

from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn

from .build_data import DB_PATH, build, write_vocab

ROOT = Path(__file__).resolve().parents[2]


def _wait_for(url: str, timeout: float = 60) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        try:
            urllib.request.urlopen(url, timeout=2)
            return True
        except Exception:
            time.sleep(0.5)
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Talk to a dbt Charts dashboard.")
    parser.add_argument("--port", type=int, default=8765, help="voice page port")
    parser.add_argument("--board-port", type=int, default=19410, help="dct serve port")
    parser.add_argument("--scale", type=float, default=1.0, help="TPC-H scale factor (1 = 6M rows)")
    parser.add_argument("--rebuild", action="store_true", help="regenerate the data")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    build(scale=args.scale, force=args.rebuild)
    if not (DB_PATH.parent / "vocab.json").exists():
        write_vocab()

    env = {**os.environ, "DO_NOT_TRACK": "1", "VD_BOARD_PORT": str(args.board_port)}
    os.environ["VD_BOARD_PORT"] = str(args.board_port)
    dct = Path(sys.executable).parent / "dct"
    # --no-cache: on this board, dct's result cache costs more than re-running DuckDB.
    board = subprocess.Popen(
        [str(dct), "serve", "--port", str(args.board_port), "--host", "127.0.0.1", "--no-cache"],
        cwd=ROOT, env=env,
    )

    def stop(*_):
        board.terminate()
        sys.exit(0)

    signal.signal(signal.SIGTERM, stop)
    print(f"Starting dbt Charts on http://127.0.0.1:{args.board_port}/sales/ ...", flush=True)
    if not _wait_for(f"http://127.0.0.1:{args.board_port}/sales/"):
        print("dct serve did not start; see the log above.", flush=True)

    url = f"http://127.0.0.1:{args.port}/"
    print(f"\nVoice dashboard: {url}\n", flush=True)
    if not args.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        uvicorn.run("voice_dashboard.app:app", host="127.0.0.1", port=args.port, log_level="warning")
    finally:
        board.terminate()


if __name__ == "__main__":
    main()
