"""The board YAML must pass `dct validate` (no data or warehouse needed)."""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_board_validates():
    dct = Path(sys.executable).parent / "dct"
    result = subprocess.run(
        [str(dct), "validate", "--strict", "charts/sales.yml"],
        capture_output=True, text=True, cwd=ROOT, env={**os.environ, "DO_NOT_TRACK": "1"},
    )
    assert result.returncode == 0, result.stdout + result.stderr
