"""Job bodies shared by `main.py` (Modal workers) and `local_server.py`
(local background worker), plus the error -> (status_code, detail) mapping
that reproduces exactly what the old synchronous endpoints answered.

Before the async contract (spec 2026-10-17) this logic was duplicated in the
two runners' endpoints; it now lives here once (consolidation decision: the
runners only wire infra). Runners pass their own module-level
`download_youtube_to_s3` / `run_video_processing_pipeline` references so the
existing patch points in tests keep working.
"""

from __future__ import annotations

import pathlib
import shutil
import uuid
from typing import Any, Callable, Optional

from core.backend_jobs import JobFailure
from core.schemas import (
    DownloadYouTubeRequest,
    DownloadYouTubeResponse,
    ProbeVideoRequest,
    ProbeVideoResponse,
    ProcessVideoRequest,
    ProcessVideoResponse,
)
from core.video_pipeline import run_video_processing_pipeline
from core.video_probe import (
    InvalidVideoFileError,
    ManualCutExceedsVideoDurationError,
    probe_video_source,
)
from core.youtube_downloader import (
    YouTubeAgeRestrictedError,
    YouTubeBotBlockedError,
    YouTubeInvalidHostError,
    YouTubeVideoUnavailableError,
    _assert_youtube_host,
    download_youtube_to_s3,
    remap_manual_cuts,
    resolve_download_time_ranges,
)

# probe_video (spec 2026-10-18): how long the presigned GET URL handed to
# ffprobe stays valid (ffprobe itself is capped at 60 s).
PROBE_URL_TTL_SECONDS = 600

INVALID_VIDEO_DETAIL = "O arquivo enviado não é um vídeo válido."
# Shown to the user as is (frontend `YOUTUBE_DOWNLOAD_BLOCKED_MESSAGE` must match).
# No "blocked"/"bot": the cause is between our server and YouTube, not the user.
YOUTUBE_BOT_BLOCKED_DETAIL = (
    "Não conseguimos baixar este vídeo do YouTube no momento. Se você tiver o arquivo "
    'do vídeo, envie pela aba "Enviar arquivo". Nenhum crédito foi cobrado.'
)

# Public name for the synchronous 400 check (RNF-SEC-06) the endpoints run
# before accepting a download job.
assert_youtube_host = _assert_youtube_host


# Adendo 1 (M2): only the public, user-actionable failures are mapped with
# their detail. Anything else returns None and `run_job` reports a generic
# 500 ("Erro interno no processamento (ref: <job_id>)"), logging the exception.


def map_download_error(exc: Exception) -> Optional[JobFailure]:
    if isinstance(exc, JobFailure):
        return exc
    if isinstance(exc, YouTubeInvalidHostError):
        return JobFailure(400, str(exc))
    if isinstance(exc, YouTubeVideoUnavailableError):
        return JobFailure(404, f"YouTube video unavailable: {exc}")
    if isinstance(exc, YouTubeAgeRestrictedError):
        return JobFailure(403, f"YouTube video is age-restricted: {exc}")
    if isinstance(exc, YouTubeBotBlockedError):
        # Fixed text (no yt-dlp output): the app shows it as is and offers the upload.
        return JobFailure(403, YOUTUBE_BOT_BLOCKED_DETAIL)
    return None


def map_probe_video_error(exc: Exception) -> Optional[JobFailure]:
    if isinstance(exc, JobFailure):
        return exc
    if isinstance(exc, InvalidVideoFileError):
        return JobFailure(422, INVALID_VIDEO_DETAIL)
    return None


def map_process_video_error(exc: Exception) -> Optional[JobFailure]:
    if isinstance(exc, JobFailure):
        return exc
    if isinstance(exc, ManualCutExceedsVideoDurationError):
        return JobFailure(422, str(exc))
    return None


def execute_download_job(
    request: DownloadYouTubeRequest,
    *,
    storage: Any,
    downloader: Callable[..., dict] = download_youtube_to_s3,
) -> DownloadYouTubeResponse:
    s3_key = request.s3_key or f"youtube/{uuid.uuid4()}/original.mp4"
    # RF-PIPE-08 / "adicionar mais cortes": manual_cuts or slice (mutually
    # exclusive) -> only the covering range(s) are downloaded.
    time_ranges = resolve_download_time_ranges(request.manual_cuts, request.slice)
    result = downloader(url=request.url, s3_key=s3_key, storage=storage, time_ranges=time_ranges)
    remapped_ranges = result.get("remapped_ranges")
    remapped_cuts = (
        remap_manual_cuts(request.manual_cuts, remapped_ranges)
        if remapped_ranges and request.manual_cuts
        else None
    )
    return DownloadYouTubeResponse(
        success=True,
        s3_key=result["s3_key"],
        title=result["title"],
        duration=result["duration"],
        thumbnail=result.get("thumbnail"),
        remapped_ranges=remapped_ranges,
        remapped_cuts=remapped_cuts,
    )


def execute_probe_job(
    request: ProbeVideoRequest,
    *,
    storage: Any,
    prober: Callable[[str], dict] = probe_video_source,
) -> ProbeVideoResponse:
    """Measures the uploaded video through a presigned GET URL (ffprobe reads
    only what it needs). A missing object behaves like an unreadable file."""
    url = storage.presigned_get_url(request.s3_key, PROBE_URL_TTL_SECONDS)
    return ProbeVideoResponse(**prober(url))


def execute_process_job(
    request: ProcessVideoRequest,
    *,
    transcriber: Any,
    moments_provider: Any,
    storage: Any,
    asd_dir: str,
    tmp_root: pathlib.Path = pathlib.Path("/tmp"),
    pipeline: Callable[..., ProcessVideoResponse] = run_video_processing_pipeline,
) -> ProcessVideoResponse:
    base_dir = tmp_root / str(uuid.uuid4())
    base_dir.mkdir(parents=True, exist_ok=True)
    try:
        return pipeline(
            request=request,
            base_dir=base_dir,
            transcriber=transcriber,
            moments_provider=moments_provider,
            storage=storage,
            asd_dir=asd_dir,
        )
    finally:
        if base_dir.exists():
            print(f"Cleaning up temp dir {base_dir}")
            shutil.rmtree(base_dir, ignore_errors=True)


__all__ = [
    "assert_youtube_host",
    "execute_download_job",
    "execute_probe_job",
    "execute_process_job",
    "map_download_error",
    "map_probe_video_error",
    "map_process_video_error",
]
