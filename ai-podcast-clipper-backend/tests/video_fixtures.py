"""Tiny real media files generated with ffmpeg, for tests that run the real
ffprobe (probe_video job, spec 2026-10-18). Deterministic (lavfi sources),
a few KB each, created in the test's tmp_path.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest


def require_ffmpeg() -> None:
    if not (shutil.which("ffmpeg") and shutil.which("ffprobe")):
        pytest.skip("ffmpeg/ffprobe não estão instalados nesta máquina")


def _ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


def make_video(path: Path, *, seconds: float = 1.0, with_audio: bool = True) -> Path:
    """64x48 test pattern, MPEG-4 video (+ AAC sine tone when with_audio)."""
    require_ffmpeg()
    inputs = ["-f", "lavfi", "-i", "testsrc=size=64x48:rate=10"]
    codecs = ["-c:v", "mpeg4"]
    if with_audio:
        inputs += ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000"]
        codecs += ["-c:a", "aac", "-shortest"]
    _ffmpeg(*inputs, "-t", str(seconds), *codecs, str(path))
    return path


def make_audio_only(path: Path, *, seconds: float = 1.0) -> Path:
    require_ffmpeg()
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000", "-t", str(seconds), "-c:a", "aac", str(path))
    return path


def make_garbage(path: Path) -> Path:
    path.write_bytes(b"this is definitely not a video file " * 64)
    return path
