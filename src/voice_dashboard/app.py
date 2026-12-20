"""Local web app: serves the voice page and the router's vocabulary.

The board itself is rendered by `dct serve` (dbt Charts) on its own port and shown
in an iframe. Slice 2 adds POST /api/ask here for open questions.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
VOCAB = ROOT / "data" / "vocab.json"

app = FastAPI(title="voice-dashboard")


@app.get("/api/config")
def config() -> JSONResponse:
    board_port = int(os.environ.get("VD_BOARD_PORT", "19410"))
    return JSONResponse({
        "boardUrl": f"http://127.0.0.1:{board_port}/sales/",
        "vocab": json.loads(VOCAB.read_text()),
        "initial": {"vars": {}, "breakdown": "region"},
    })


@app.get("/")
def index() -> FileResponse:
    return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-store"})


app.mount("/", StaticFiles(directory=WEB), name="web")
