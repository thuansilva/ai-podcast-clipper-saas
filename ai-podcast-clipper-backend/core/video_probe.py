"""Real video duration probing (ffprobe) and manual-cut duration validation.

Spec: docs/historico/superpowers/specs/2026-10-09-manual-cuts-process-video-contract-v2-spec.md
(section 5, RN-PIPE-MANUAL-06/07). The real duration of the source video is
only known after `resolve_input_video_path` downloads/copies it locally —
this cannot be validated inside `ProcessVideoRequest` (Pydantic), which is
evaluated before any handler runs.
"""

import json
import logging
import math
import pathlib
import subprocess
from typing import Any, Dict, List, Optional, TYPE_CHECKING

if TYPE_CHECKING:
    from core.schemas import ManualCut

logger = logging.getLogger(__name__)

# probe_video (spec 2026-10-18): hard cap for one ffprobe run over a URL.
PROBE_TIMEOUT_SECONDS = 60


class InvalidVideoFileError(ValueError):
    """The probed source is not a usable video (no video stream, no positive
    duration, or ffprobe could not read it). Message never carries the source
    (it may be a presigned URL with credentials)."""


class VideoProbeTimeoutError(RuntimeError):
    """ffprobe did not finish within PROBE_TIMEOUT_SECONDS (internal error)."""


def _positive_finite(raw: Any) -> Optional[float]:
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value > 0 else None


def probe_video_source(source: str, timeout: float = PROBE_TIMEOUT_SECONDS) -> Dict[str, Any]:
    """Probe a video by path or URL (e.g. a presigned GET URL) with ffprobe,
    reading only what ffprobe needs instead of downloading the whole file.

    Returns `{duration, has_video, has_audio, width, height, format_name}`.
    Raises InvalidVideoFileError for anything that is not a video with a
    positive, finite duration, and VideoProbeTimeoutError on timeout. Neither
    error (nor its context) contains `source`.
    """
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v", "error",
                "-show_entries", "format=duration,format_name:stream=codec_type,width,height,duration",
                "-of", "json",
                source,
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
            shell=False,
        )
    except subprocess.TimeoutExpired:
        raise VideoProbeTimeoutError(f"ffprobe did not finish within {timeout:g}s") from None

    if result.returncode != 0:
        stderr = (result.stderr or "").replace(source, "<source>").strip()[:500]
        logger.warning("ffprobe could not read the probed source (exit %s): %s", result.returncode, stderr)
        raise InvalidVideoFileError("ffprobe could not read the file")

    try:
        payload = json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        raise InvalidVideoFileError("ffprobe returned unreadable output") from None

    streams = payload.get("streams") or []
    video_streams = [s for s in streams if s.get("codec_type") == "video"]
    if not video_streams:
        raise InvalidVideoFileError("no video stream")

    fmt = payload.get("format") or {}
    duration = _positive_finite(fmt.get("duration"))
    if duration is None:
        stream_durations = [d for d in (_positive_finite(s.get("duration")) for s in streams) if d is not None]
        duration = max(stream_durations) if stream_durations else None
    if duration is None:
        raise InvalidVideoFileError("no positive duration")

    video = video_streams[0]
    return {
        "duration": duration,
        "has_video": True,
        "has_audio": any(s.get("codec_type") == "audio" for s in streams),
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "format_name": str(fmt.get("format_name") or ""),
    }


def has_video_stream(video_path: pathlib.Path) -> bool:
    """Returns True if ffprobe reports at least one video stream with a
    positive (or unreported) duration in `video_path`; False otherwise.

    Guards against a video silently losing its video track somewhere in the
    pipeline — concretely, yt-dlp picking an HLS-only video format
    (`protocol=m3u8_native`) for a partial/time-ranged YouTube download (see
    `core.youtube_downloader._download_time_ranges_to_s3`), which produces an
    audio-only output file with exit code 0 and a normal container duration,
    so neither alone is enough to catch it.
    """
    result = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-select_streams", "v",
            "-show_entries", "stream=codec_type,duration",
            "-of", "json",
            str(video_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    try:
        payload = json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        return False

    for stream in payload.get("streams") or []:
        if stream.get("codec_type") != "video":
            continue
        duration_raw = stream.get("duration")
        if duration_raw in (None, "N/A"):
            # Some codecs/containers don't report a per-stream duration;
            # presence of a video stream (already filtered by
            # `-select_streams v`) is sufficient evidence on its own.
            return True
        try:
            if float(duration_raw) > 0:
                return True
        except ValueError:
            return True
    return False


def get_video_duration_seconds(video_path: pathlib.Path) -> float:
    """Probe the real duration (seconds) of a local video file via ffprobe."""
    result = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(video_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(result.stdout.strip())


class ManualCutExceedsVideoDurationError(ValueError):
    """Raised when any manual cut's end timestamp exceeds the real duration
    of the source video, discovered only after download/probe."""


def validate_manual_cuts_against_duration(
    manual_cuts: List["ManualCut"], video_duration_seconds: float
) -> None:
    """Reject the whole request (RN-PIPE-MANUAL-06) if any single manual cut's
    `end` exceeds the real duration of the source video. Overlapping cuts are
    permitted (RN-PIPE-MANUAL-07) — no overlap check happens here."""
    for cut in manual_cuts:
        if cut.end > video_duration_seconds:
            raise ManualCutExceedsVideoDurationError(
                f"Manual cut end timestamp ({cut.end}s) exceeds the source "
                f"video duration ({video_duration_seconds:.2f}s)"
            )
