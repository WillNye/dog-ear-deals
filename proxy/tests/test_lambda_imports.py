import subprocess
import sys
from pathlib import Path

PROXY_DIR = Path(__file__).resolve().parent.parent

BLOCKER = """
import importlib.abc, sys

class Block(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0].startswith("mypy_boto3") or name.startswith("dogear_proxy.testing"):
            raise ModuleNotFoundError(name)
        return None

sys.meta_path.insert(0, Block())
import {module}
"""


def _import_without_stubs(module: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", BLOCKER.format(module=module)],
        cwd=PROXY_DIR,
        capture_output=True,
        text=True,
        check=False,
    )


def test_killswitch_imports_without_type_stubs() -> None:
    result = _import_without_stubs("dogear_killswitch.handler")
    assert result.returncode == 0, result.stderr


def test_proxy_app_imports_without_type_stubs() -> None:
    """Also without `dogear_proxy.testing` (the fixture recorder's sanitizer): build_lambda_zip.sh leaves it out."""
    result = _import_without_stubs("dogear_proxy.app")
    assert result.returncode == 0, result.stderr


def test_lambda_zip_leaves_test_code_out() -> None:
    script = (PROXY_DIR / "scripts" / "build_lambda_zip.sh").read_text()
    assert 'rm -rf "$BUILD/proxy/dogear_proxy/testing"' in script
    assert "dogear_proxy/testing/ in proxy.zip" in script  # the sanity check that fails the build if it is back
