"""Local GPU dev runner for the AI Podcast Clipper pipeline.

Thin FastAPI wrapper used to run the pipeline on your own GPU during
development, without spending Modal credits. Like `main.py` (the Modal
deploy wrapper), this module is intentionally thin: the actual processing
logic (transcription, active speaker detection, vertical crop, subtitles,
S3 upload) lives in `core/` and is shared by both runners — see `AGENTS.md`
for the consolidation rationale. The only things that belong here are:

  - FastAPI app/auth/env-var wiring (vs. Modal decorators/secrets in
    `main.py`).
  - The torchaudio/pyannote/pytorch compatibility monkey-patches below,
    which are a local-environment concern (recent PyTorch defaults that
    break whisperx/pyannote on a dev machine) and have nothing to do with
    pipeline logic.

Run with: `python local_server.py` (uvicorn on 0.0.0.0:8000).

Prerequisite for subtitles to render with the right font: unlike `main.py`
(whose Modal container image bakes in every font core/fonts.py declares),
this local runner does not install any fonts for you — it depends on
whatever is already on your machine. Run `scripts/install-fonts.sh` once
before processing a video, or presets other than the ones already covered
by a system "Anton" install may silently render with a substituted font
(fontconfig does this without any error/log line).
"""

import hmac
import logging
import os

os.environ.setdefault("TORCH_HOME", "/tmp/ai-podcast-clipper-models")

from typing import Optional

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

auth_scheme = HTTPBearer()


def verify_auth_token(token: HTTPAuthorizationCredentials = Depends(auth_scheme)) -> None:
    expected_token = os.environ.get("AUTH_TOKEN") or ""
    # RNF-SEC-07: constant-time comparison (no timing side channel); bytes so a
    # non-ASCII bearer is a clean 401 instead of a TypeError/500. An empty
    # AUTH_TOKEN or bearer is always rejected (never "open by misconfig").
    if not expected_token or not token.credentials or not hmac.compare_digest(
        token.credentials.encode("utf-8"), expected_token.encode("utf-8")
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )


# --- Local-only compatibility shims (must run before whisperx/pyannote get
# imported anywhere below, including transitively via core.transcription) ---

# Monkey-patch torchaudio para retrocompatibilidade com pyannote.audio e whisperx
import torchaudio
import soundfile as sf

if not hasattr(torchaudio, "AudioMetaData"):
    class AudioMetaData:
        def __init__(self, sample_rate, num_frames, num_channels, bits_per_sample, encoding):
            self.sample_rate = sample_rate
            self.num_frames = num_frames
            self.num_channels = num_channels
            self.bits_per_sample = bits_per_sample
            self.encoding = encoding
    torchaudio.AudioMetaData = AudioMetaData

if not hasattr(torchaudio, "info"):
    def _mock_info(uri, *args, **kwargs):
        info = sf.info(uri)
        return AudioMetaData(
            sample_rate=info.samplerate,
            num_frames=info.frames,
            num_channels=info.channels,
            bits_per_sample=16,
            encoding=info.subtype
        )
    torchaudio.info = _mock_info

if not hasattr(torchaudio, "list_audio_backends"):
    torchaudio.list_audio_backends = lambda: ["soundfile"]
if not hasattr(torchaudio, "get_audio_backend"):
    torchaudio.get_audio_backend = lambda: "soundfile"

# PyTorch 2.6 defaults weights_only=True which breaks pyannote/whisperx loading.
import torch
import torch.serialization
import omegaconf.listconfig
import omegaconf.dictconfig
import omegaconf.base
import pyannote.audio.core.model
import pytorch_lightning.callbacks.model_checkpoint

try:
    torch.serialization.add_safe_globals([
        omegaconf.listconfig.ListConfig,
        omegaconf.dictconfig.DictConfig,
        omegaconf.base.ContainerMetadata,
        omegaconf.base.Metadata,
        pyannote.audio.core.model.Model,
        pytorch_lightning.callbacks.model_checkpoint.ModelCheckpoint
    ])
except Exception as e:
    print("Warning: Failed to add safe globals:", e)

# Hard override of torch.load internal functions just in case
_original_load = torch.serialization.load
def _mock_load(*args, **kwargs):
    kwargs["weights_only"] = False
    return _original_load(*args, **kwargs)
torch.serialization.load = _mock_load
torch.load = _mock_load

# --- End of compatibility shims ---

from dotenv import load_dotenv

load_dotenv()

from google import genai

from core.backend_jobs import (
    BackgroundJobExecutor,
    CallbackConfigError,
    CallbackSender,
    InMemoryJobRegistry,
    LocalJobHandle,
    accept_job,
    cancel_job as cancel_registered_job,
    load_callback_config,
    run_job,
)
from core.job_handlers import (
    assert_youtube_host,
    execute_download_job,
    execute_probe_job,
    execute_process_job,
    map_download_error,
    map_probe_video_error,
    map_process_video_error,
)
from core.moments_factory import create_moments_provider
from core.rate_limit import (
    enforce_rate_limit,
    make_cancel_job_rate_limiter,
    make_download_youtube_rate_limiter,
    make_probe_video_rate_limiter,
    make_process_video_rate_limiter,
)
from core.schemas import (
    CancelJobRequest,
    CancelJobResponse,
    DownloadYouTubeJobRequest,
    JobAcceptedResponse,
    ProbeVideoJobRequest,
    ProcessVideoJobRequest,
    ProcessVideoRequest,
    ProcessVideoResponse,
)
from core.storage.factory import create_object_storage
from core.transcription import WhisperTranscriber
from core.video_pipeline import run_video_processing_pipeline
from core.video_probe import ManualCutExceedsVideoDurationError  # noqa: F401 (re-exported for tests)
from core.youtube_downloader import YouTubeInvalidHostError, download_youtube_to_s3

ASD_DIR = os.environ.get("ASD_DIR", "/asd")

app = FastAPI(title="Local Podcast Clipper Backend")

logger = logging.getLogger(__name__)

# RNF-RL-03: same per-IP limiter and defaults as main.py (shared
# core/rate_limit.py). Single process here, so the counters really are shared
# by every request this server receives (on Modal they are per container).
PROCESS_VIDEO_RATE_LIMITER = make_process_video_rate_limiter()
DOWNLOAD_YOUTUBE_RATE_LIMITER = make_download_youtube_rate_limiter()
CANCEL_JOB_RATE_LIMITER = make_cancel_job_rate_limiter()
PROBE_VIDEO_RATE_LIMITER = make_probe_video_rate_limiter()


def throttle_process_video(http_request: Request) -> None:
    enforce_rate_limit(PROCESS_VIDEO_RATE_LIMITER, http_request)


def throttle_download_youtube(http_request: Request) -> None:
    enforce_rate_limit(DOWNLOAD_YOUTUBE_RATE_LIMITER, http_request)


def throttle_cancel_job(http_request: Request) -> None:
    enforce_rate_limit(CANCEL_JOB_RATE_LIMITER, http_request)


def throttle_probe_video(http_request: Request) -> None:
    enforce_rate_limit(PROBE_VIDEO_RATE_LIMITER, http_request)


@app.get("/")
def health_check():
    return {"status": "ok"}


# --- Async jobs (spec docs/historico/superpowers/specs/2026-10-17-backend-
# jobs-assincronos-webhook-spec.md) ------------------------------------------
#
# Same contract as main.py: sync checks (rate limit, auth, schema, YouTube
# host, webhook config) -> idempotent claim of `job_id` -> 202. Processing
# runs on ONE GPU worker (one local GPU, GPU jobs never overlap); download and
# probe run on a separate CPU worker (spec 2026-10-18), so they never wait
# behind a multi-minute GPU job. The outcome always goes to
# BACKEND_WEBHOOK_URL as a signed callback. Locally that URL is reachable as
# http://localhost:3000/... (no tunnel needed).
#
# Module-level, looked up at call time, so tests can swap them.
JOB_REGISTRY = InMemoryJobRegistry()
JOB_EXECUTOR = BackgroundJobExecutor(name="backend-gpu-job-worker")
CPU_JOB_EXECUTOR = BackgroundJobExecutor(name="backend-cpu-job-worker")


def default_callback_sender() -> CallbackSender:
    return CallbackSender.from_env()


make_callback_sender = default_callback_sender


def _callback_sender_or_500() -> CallbackSender:
    # Fail fast (sync 500) instead of running a job that could never report.
    # Generic text to the caller, details only in the log (Adendo 1, M2).
    try:
        load_callback_config()
    except CallbackConfigError:
        logger.exception("backend webhook misconfigured")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Backend indisponível para novos jobs (configuração interna).",
        )
    return make_callback_sender()


def _enqueue(job_id: str, job_type: str, work, sender, error_mapper, *, cpu: bool = False) -> JSONResponse:
    """Claims job_id and queues the job with a handle, so /cancel_job can drop
    it while queued or silence its callback while running (Adendo 1, M1).
    `cpu=True` uses the CPU queue (download/probe) instead of the GPU one."""
    handle = LocalJobHandle()
    executor = CPU_JOB_EXECUTOR if cpu else JOB_EXECUTOR

    def job():
        run_job(job_id, job_type, work, sender, error_mapper=error_mapper, is_cancelled=handle.is_cancelled)

    try:
        body = accept_job(job_id, JOB_REGISTRY, lambda: executor.submit(job, handle=handle))
    except Exception:
        logger.exception("failed to queue job %s", job_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Falha ao disparar o job. Tente novamente.",
        )
    return _accepted(body)


def _accepted(body: dict) -> JSONResponse:
    return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=JobAcceptedResponse(**body).model_dump())


# Route-level dependency: runs before the Bearer check (token guessing and
# header-less floods are throttled too).
@app.post("/download_youtube", status_code=202, dependencies=[Depends(throttle_download_youtube)])
def download_youtube(
    req: DownloadYouTubeJobRequest, _: None = Depends(verify_auth_token)
) -> JobAcceptedResponse:
    # RNF-SEC-06 (SSRF): non-YouTube host is a sync 400, before any job exists.
    try:
        assert_youtube_host(req.url)
    except YouTubeInvalidHostError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    sender = _callback_sender_or_500()
    core_request = req.to_core_request()

    def work():
        # Same shared logic as main.py's worker (RNF-SEC-06/18): pluggable
        # storage (MinIO in local dev), returned s3_key is always a storage key.
        return execute_download_job(
            core_request, storage=create_object_storage(), downloader=download_youtube_to_s3
        )

    return _enqueue(req.job_id, "download_youtube", work, sender, map_download_error, cpu=True)


@app.post("/probe_video", status_code=202, dependencies=[Depends(throttle_probe_video)])
def probe_video(req: ProbeVideoJobRequest, _: None = Depends(verify_auth_token)) -> JobAcceptedResponse:
    # Upload direto (spec 2026-10-18): real duration measured on the server
    # (ffprobe through a presigned GET URL), never trusted from the browser.
    sender = _callback_sender_or_500()
    core_request = req.to_core_request()

    def work():
        return execute_probe_job(core_request, storage=create_object_storage())

    return _enqueue(req.job_id, "probe_video", work, sender, map_probe_video_error, cpu=True)


class LocalVideoProcessor:
    """Lazily loads the shared WhisperX transcriber + Gemini client, sized
    for a local GPU via env vars instead of the fixed prod config Modal
    uses (see `main.py`), then delegates to the shared `core` pipeline."""

    def __init__(self):
        self.transcriber: Optional[WhisperTranscriber] = None
        self.gemini_client = None
        self.moments_provider = None
        self.storage = None

    def load_model(self) -> None:
        print("Loading models (configurable via WHISPER_* env vars for local VRAM budgets)")
        self.transcriber = WhisperTranscriber(
            model_name=os.environ.get("WHISPER_MODEL", "small"),
            device=os.environ.get("WHISPER_DEVICE", "cuda"),
            compute_type=os.environ.get("WHISPER_COMPUTE_TYPE", "float16"),
            batch_size=4,
        )
        self.transcriber.load()
        print("Transcription models loaded...")

        # Built unconditionally (dummy fallback key), same reasoning as
        # main.py: keeps a Gemini client around even when MOMENTS_PROVIDER
        # is set to "claude".
        print("Creating gemini client...")
        self.gemini_client = genai.Client(api_key=os.environ.get("GEMINI_API_KEY", "dummy_key"))
        print("Created gemini client...")

        self.storage = create_object_storage()
        self.moments_provider = create_moments_provider(gemini_client=self.gemini_client)

    def process_video(self, request: ProcessVideoRequest) -> ProcessVideoResponse:
        return execute_process_job(
            request,
            transcriber=self.transcriber,
            moments_provider=self.moments_provider,
            storage=self.storage,
            asd_dir=ASD_DIR,
            pipeline=run_video_processing_pipeline,
        )


video_processor = LocalVideoProcessor()
models_loaded = False


def _ensure_models_loaded() -> None:
    global models_loaded
    if not models_loaded:
        video_processor.load_model()
        models_loaded = True


@app.post("/process_video", status_code=202, dependencies=[Depends(throttle_process_video)])
def process_video_endpoint(
    req: ProcessVideoJobRequest, _: None = Depends(verify_auth_token)
) -> JobAcceptedResponse:
    sender = _callback_sender_or_500()
    core_request = req.to_core_request()

    def work():
        # Model loading happens on the worker (first job), not in the request.
        _ensure_models_loaded()
        return video_processor.process_video(core_request)

    return _enqueue(req.job_id, "process_video", work, sender, map_process_video_error)


@app.post("/cancel_job", status_code=202, dependencies=[Depends(throttle_cancel_job)])
def cancel_job_endpoint(req: CancelJobRequest, _: None = Depends(verify_auth_token)) -> CancelJobResponse:
    # Queued -> dropped without callback; running -> marked, finishes without
    # any callback; unknown -> tombstone. Always 202 (Adendo 1, M1).
    body = cancel_registered_job(req.job_id, JOB_REGISTRY, lambda handle: handle.cancel())
    return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=CancelJobResponse(**body).model_dump())


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
