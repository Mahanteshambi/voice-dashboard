"""Runs the JavaScript router tests (tests/router.test.mjs) under pytest.

The router lives in web/router.js because it runs in the browser; Node runs the
same file here. Install Node with `brew install node` if this test is skipped.
"""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_router_phrases():
    result = subprocess.run(
        ["node", "--test", str(ROOT / "tests" / "router.test.mjs")],
        capture_output=True, text=True, cwd=ROOT,
    )
    assert result.returncode == 0, result.stdout + result.stderr
