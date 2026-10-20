"""The Modal CPU image must be able to import main.py.

Modal imports the WHOLE main.py module in every container, including the CPU
ones (download_youtube / run_download_job / probe_video / run_probe_job). Before
2026-10-18 `cpu_image` lacked packages main.py imports at the top (directly or
through core/*), so those functions would crash on import in Modal (checklist
item "cpu_image do Modal sem google-genai"). These tests read the real imports
with `ast` (no Modal needed) and compare them with `main.CPU_IMAGE_PACKAGES`.
"""

import ast
import pathlib
import re
import sys

import main

BACKEND = pathlib.Path(main.__file__).parent
REQUIREMENTS = BACKEND / "requirements.txt"

# import root -> distribution that provides it in the CPU image
IMPORT_TO_DISTRIBUTION = {
    "google": "google-genai",
    "anthropic": "anthropic",
    "pysubs2": "pysubs2",
    "numpy": "numpy",
    "tqdm": "tqdm",
    "yt_dlp": "yt-dlp",
    "boto3": "boto3",
    "botocore": "boto3",
    "fastapi": "fastapi",
    "pydantic": "fastapi",  # dependency of fastapi[standard]
    "starlette": "fastapi",
    "opentelemetry": "opentelemetry-sdk",
}
# Provided by the Modal runtime itself.
RUNTIME_PROVIDED = {"modal"}


def _dist_name(spec: str) -> str:
    return re.split(r"[\[=<>!~ ]", spec, maxsplit=1)[0].lower()


def _top_level_imports(path: pathlib.Path) -> set:
    """Module-level imports only (not inside functions/classes or TYPE_CHECKING)."""
    roots = set()
    tree = ast.parse(path.read_text())

    def visit(nodes):
        for node in nodes:
            if isinstance(node, ast.Import):
                roots.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                roots.add(node.module)
            elif isinstance(node, ast.Try):
                # `try: import cv2 except ImportError: cv2 = None` is optional
                # on purpose (core/vertical_video.py, core/transcription.py):
                # importing main.py does not need it.
                optional = any(
                    handler.type is not None
                    and any(name in ast.unparse(handler.type) for name in ("ImportError", "ModuleNotFoundError"))
                    for handler in node.handlers
                )
                if not optional:
                    visit(node.body)
            elif isinstance(node, ast.If) and "TYPE_CHECKING" not in ast.unparse(node.test):
                visit(node.body)

    visit(tree.body)
    return roots


def _third_party_roots_reachable_from_main() -> set:
    seen, pending, third_party = set(), [BACKEND / "main.py"], set()
    while pending:
        path = pending.pop()
        if path in seen:
            continue
        seen.add(path)
        for module in _top_level_imports(path):
            root = module.split(".")[0]
            if root == "core":
                candidate = BACKEND.joinpath(*module.split("."))
                for file in (candidate.with_suffix(".py"), candidate / "__init__.py"):
                    if file.exists():
                        pending.append(file)
                # `from core.storage import factory` style
                parent = BACKEND.joinpath(*module.split(".")[:-1]).with_suffix(".py")
                if parent.exists():
                    pending.append(parent)
            elif root not in sys.stdlib_module_names and root != "__future__":
                third_party.add(root)
    return third_party


def test_every_third_party_import_of_main_is_installed_in_the_cpu_image():
    installed = {_dist_name(spec) for spec in main.CPU_IMAGE_PACKAGES}
    missing = {}
    for root in sorted(_third_party_roots_reachable_from_main() - RUNTIME_PROVIDED):
        dist = IMPORT_TO_DISTRIBUTION.get(root)
        if dist is None or dist not in installed:
            missing[root] = dist
    assert not missing, (
        f"main.py (top level, incl. core/*) imports {missing} but cpu_image does not install them. "
        "Add the pinned package to CPU_IMAGE_PACKAGES (and to IMPORT_TO_DISTRIBUTION here)."
    )


def test_cpu_image_packages_are_pinned_to_the_same_versions_as_requirements():
    pins = {}
    for line in REQUIREMENTS.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if "==" in line:
            pins[_dist_name(line)] = line
    for spec in main.CPU_IMAGE_PACKAGES:
        assert spec == pins.get(_dist_name(spec)), f"{spec!r} must match requirements.txt ({pins.get(_dist_name(spec))!r})"


def test_cpu_image_is_built_from_cpu_image_packages():
    tree = ast.parse((BACKEND / "main.py").read_text())
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "cpu_image" for t in node.targets):
            assert "CPU_IMAGE_PACKAGES" in ast.unparse(node.value)
            assert 'apt_install(["ffmpeg"])' in ast.unparse(node.value).replace("'", '"')
            return
    raise AssertionError("cpu_image assignment not found in main.py")
