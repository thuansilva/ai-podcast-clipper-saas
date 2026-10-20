"""Modal deploy wrapper for the AI Podcast Clipper pipeline.

This module is intentionally thin: it only wires up Modal infra (container
image, GPU class, secrets, volumes, auth) around the actual processing
logic, which lives in `core/` and is shared with the local dev runner
(`local_server.py`) — see `AGENTS.md` for the consolidation rationale. Keep
new processing logic in `core/`, not here.
"""

import hmac
import logging
import os

import modal
from fastapi import Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from google import genai

from core.fonts import iter_download_commands as iter_font_download_commands
from core.moments import identify_moments as core_identify_moments
from core.moments_factory import create_moments_provider
from core.otel_setup import setup_otel
from core.rate_limit import (
    enforce_rate_limit,
    make_cancel_job_rate_limiter,
    make_download_youtube_rate_limiter,
    make_probe_video_rate_limiter,
    make_process_video_rate_limiter,
)
from core.backend_jobs import (
    CallbackConfigError,
    CallbackSender,
    ModalDictJobRegistry,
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
from core.schemas import (
    CancelJobRequest,
    CancelJobResponse,
    DownloadYouTubeJobRequest,
    DownloadYouTubeRequest,
    JobAcceptedResponse,
    MomentsExtraction,
    ProbeVideoJobRequest,
    ProbeVideoRequest,
    ProcessVideoJobRequest,
    ProcessVideoRequest,
)
from core.storage.factory import create_object_storage
from core.transcription import WhisperTranscriber
from core.video_pipeline import run_video_processing_pipeline
from core.youtube_downloader import YouTubeInvalidHostError, download_youtube_to_s3

# Roda em cada cold start do container (Modal reimporta main.py do zero por
# container). Mesma função usada pelo stub local, só muda o service_name —
# ver core/otel_setup.py.
setup_otel("ai-podcast-clipper-backend")


# Every font family referenced by any subtitle preset (core/fonts.py is the
# single source of truth shared with core/subtitle_styles.py) must be
# downloaded and installed here, or ffmpeg's `ass=` filter silently
# substitutes a different font with no error (the original bug: only
# "Anton" was ever downloaded, so 6 of 11 presets rendered with the wrong
# typeface). Do not hardcode a font URL directly in this file — add it to
# core/fonts.py::FONT_FILE_DOWNLOADS instead, so main.py,
# scripts/install-fonts.sh and the test contract
# (tests/test_font_contract.py) all stay in sync.
_FONT_DOWNLOAD_COMMANDS = [
    f"wget -O /usr/share/fonts/truetype/custom/{dest} {url}"
    for dest, url in iter_font_download_commands()
]

image = (modal.Image.from_registry(
    "nvidia/cuda:12.4.0-devel-ubuntu22.04", add_python="3.12")
    .apt_install(["ffmpeg", "libgl1-mesa-glx", "wget", "libcudnn8", "libcudnn8-dev"])
    .pip_install_from_requirements("requirements.txt")
    .run_commands(
        ["mkdir -p /usr/share/fonts/truetype/custom"]
        + _FONT_DOWNLOAD_COMMANDS
        + ["fc-cache -f -v"]
    )
    .add_local_dir("asd", "/asd", copy=True)
    # Bake the LR-ASD face detector weights into the image (the vendored code
    # would otherwise fetch them from Google Drive on every cold start, with a
    # gdown CLI flag that no longer exists). core/asd_runner.py still retries
    # at runtime if this download fails.
    .run_commands([
        "test -s /asd/model/faceDetector/s3fd/sfd_face.pth || "
        "python -c \"import gdown; gdown.download(id='1KafnHz7ccT-3IyddBsL5yi2xGtxAKypt', "
        "output='/asd/model/faceDetector/s3fd/sfd_face.pth', quiet=False)\" || "
        "echo 'WARN: sfd_face.pth download failed at build; asd_runner will retry at runtime'"
    ]))

# Modal imports the WHOLE main.py in every container, including the CPU ones
# (download/probe), so the CPU image must install every third-party package
# main.py imports at the top, directly or through core/* (google-genai via
# core.moments, anthropic via core.claude_moments, pysubs2/numpy/tqdm via
# core.video_pipeline -> core.clip_pipeline). Same pins as requirements.txt;
# tests/test_modal_cpu_image.py checks both things from the real imports.
CPU_IMAGE_PACKAGES = [
    "yt-dlp==2026.8.19",
    "boto3==1.43.92",
    "fastapi[standard]==0.141.1",
    "google-genai==2.23.0",
    "anthropic==1.13.0",
    "pysubs2==1.9.0",
    "numpy==2.0.2",
    "tqdm==4.70.0",
    "opentelemetry-api==1.45.0",
    "opentelemetry-sdk==1.45.0",
    "opentelemetry-instrumentation-fastapi==0.66b0",
    "opentelemetry-exporter-otlp-proto-http==1.45.0",
]

cpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install(["ffmpeg"])
    .pip_install(CPU_IMAGE_PACKAGES)
)

app = modal.App("ai-podcast-clipper", image=image)

volume = modal.Volume.from_name(
    "ai-podcast-clipper-model-cache", create_if_missing=True
)

mount_path = "/root/.cache/torch"

auth_scheme = HTTPBearer()

logger = logging.getLogger(__name__)

ASD_DIR = "/asd"

# RNF-RL-03: per-IP throttling (defaults 10/min process_video, 30/min
# download_youtube; env-overridable — see core/rate_limit.py). In-memory, so
# on Modal these counters are PER CONTAINER: not shared between replicas and
# lost on scale-down. Best-effort against a single origin hammering a warm
# container, not a global guarantee (checklist-go-live.md documents it).
PROCESS_VIDEO_RATE_LIMITER = make_process_video_rate_limiter()
DOWNLOAD_YOUTUBE_RATE_LIMITER = make_download_youtube_rate_limiter()
CANCEL_JOB_RATE_LIMITER = make_cancel_job_rate_limiter()
PROBE_VIDEO_RATE_LIMITER = make_probe_video_rate_limiter()


# Module-level lookup at call time (not a captured reference) so tests can
# swap the limiter. Declared as the LAST parameter of each endpoint so the
# existing positional raw calls keep working; FastAPI still resolves it
# before the function body, i.e. before the Bearer token comparison — wrong
# token guesses are throttled too.
def _throttle_process_video(http_request: Request) -> None:
    enforce_rate_limit(PROCESS_VIDEO_RATE_LIMITER, http_request)


def _throttle_download_youtube(http_request: Request) -> None:
    enforce_rate_limit(DOWNLOAD_YOUTUBE_RATE_LIMITER, http_request)


def _throttle_cancel_job(http_request: Request) -> None:
    enforce_rate_limit(CANCEL_JOB_RATE_LIMITER, http_request)


def _throttle_probe_video(http_request: Request) -> None:
    enforce_rate_limit(PROBE_VIDEO_RATE_LIMITER, http_request)


# --- Async jobs (spec docs/historico/superpowers/specs/2026-10-17-backend-
# jobs-assincronos-webhook-spec.md) ------------------------------------------
#
# The web endpoints are light CPU functions: rate limit -> auth -> schema
# (job_id required) -> callback config -> idempotency (modal.Dict shared by
# every container) -> `.spawn()` of the worker -> 202. They never wait for the
# work, so the caller (an Inngest step on a Vercel function) is released in
# milliseconds. The workers run the shared core job bodies and always report
# the outcome to BACKEND_WEBHOOK_URL with an HMAC-signed callback
# (core/backend_jobs.py::run_job).

JOB_REGISTRY_DICT_NAME = "ai-podcast-clipper-jobs"


def _job_registry() -> ModalDictJobRegistry:
    # Looked up per request (not at import) so tests/local imports never touch
    # Modal's servers; `from_name` is lazy until first use anyway.
    return ModalDictJobRegistry(
        modal.Dict.from_name(JOB_REGISTRY_DICT_NAME, create_if_missing=True)
    )


def _verify_bearer(token: HTTPAuthorizationCredentials) -> None:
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


def _require_callback_config() -> None:
    # Fail fast (sync 500) instead of spending GPU on a job that could never
    # report back. Generic text to the caller, details only in the log
    # (Adendo 1, M2: never echo the webhook URL/config).
    try:
        load_callback_config()
    except CallbackConfigError:
        logger.exception("backend webhook misconfigured")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Backend indisponível para novos jobs (configuração interna).",
        )


def _make_callback_sender() -> CallbackSender:
    return CallbackSender.from_env()


def _accept(job_id: str, dispatch) -> JSONResponse:
    try:
        body = accept_job(job_id, _job_registry(), dispatch)
    except Exception:
        # The claim was released by accept_job: the caller's retry (same
        # job_id) can dispatch for real. Details only in the log (M2).
        logger.exception("failed to dispatch job %s", job_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Falha ao disparar o job. Tente novamente.",
        )
    return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=JobAcceptedResponse(**body).model_dump())


@app.cls(
    gpu="L40S",
    timeout=900,
    retries=0,
    scaledown_window=20,
    # RNF/checklist (HIGH, P0): teto de custo de GPU — sem isso, um flood de
    # /process_video (token estático; o rate limit por IP — RNF-RL-03 — é
    # por container, não global) escalaria containers sem limite. Valor conservador (decisão do
    # usuário, 2026-10-12); ajustar depois com dado real de uso. Jobs além
    # desse teto ficam na fila do Modal (spawn), não são recusados.
    max_containers=2,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
    volumes={mount_path: volume},
)
class AiPodcastClipper:
    @modal.enter()
    def load_model(self):
        print("Loading models")

        self.transcriber = WhisperTranscriber(
            model_name="large-v2", device="cuda", compute_type="float16"
        )
        self.transcriber.load()

        # Built unconditionally (dummy fallback key) so `self.gemini_client`
        # stays available for the legacy `identify_moments` method below even
        # when MOMENTS_PROVIDER="claude" — same "dummy_key" pattern as
        # core/moments.py's own default client builder.
        print("Creating gemini client...")
        self.gemini_client = genai.Client(api_key=os.environ.get("GEMINI_API_KEY", "dummy_key"))
        print("Created gemini client...")

        self.storage = create_object_storage()
        self.moments_provider = create_moments_provider(gemini_client=self.gemini_client)

    def identify_moments(self, transcript: list, genre: "str | None" = None) -> MomentsExtraction:
        """Thin delegate to core.moments so this stays testable/instantiable
        as a plain class (see tests/test_gemini_schema.py)."""
        return core_identify_moments(
            transcript, gemini_client=getattr(self, "gemini_client", None), genre=genre
        )

    @modal.method()
    def run_process_job(self, job_id: str, request_data: dict) -> None:
        """GPU worker spawned by the `process_video` endpoint. Never raises
        for a job failure: the outcome always goes out as the callback."""
        request = ProcessVideoRequest.model_validate(request_data)
        run_job(
            job_id,
            "process_video",
            lambda: execute_process_job(
                request,
                transcriber=self.transcriber,
                moments_provider=self.moments_provider,
                storage=self.storage,
                asd_dir=ASD_DIR,
                pipeline=run_video_processing_pipeline,
            ),
            _make_callback_sender(),
            error_mapper=map_process_video_error,
        )


def _spawn_process_job(job_id: str, request_data: dict) -> str:
    # The FunctionCall id goes into the idempotency registry so /cancel_job
    # can cancel it (Adendo 1, M1).
    return AiPodcastClipper().run_process_job.spawn(job_id, request_data).object_id


# CPU-only web endpoint (no `gpu=`): uses the app's default image because
# main.py imports the full pipeline stack at module level.
@app.function(
    timeout=60,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
)
@modal.fastapi_endpoint(method="POST")
def process_video(
    request: ProcessVideoJobRequest,
    token: HTTPAuthorizationCredentials = Depends(auth_scheme),
    _throttle: None = Depends(_throttle_process_video),
) -> JobAcceptedResponse:
    _verify_bearer(token)
    _require_callback_config()
    request_data = request.to_core_request().model_dump(mode="json")
    return _accept(request.job_id, lambda: _spawn_process_job(request.job_id, request_data))


@app.function(
    image=cpu_image,
    timeout=600,
    # Adendo 1 (A1): same container cap as the GPU class; extra jobs wait in
    # Modal's queue.
    max_containers=2,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
)
def run_download_job(job_id: str, request_data: dict) -> None:
    """CPU worker spawned by the `download_youtube` endpoint."""
    request = DownloadYouTubeRequest.model_validate(request_data)
    run_job(
        job_id,
        "download_youtube",
        lambda: execute_download_job(
            request, storage=create_object_storage(), downloader=download_youtube_to_s3
        ),
        _make_callback_sender(),
        error_mapper=map_download_error,
    )


def _spawn_download_job(job_id: str, request_data: dict) -> str:
    return run_download_job.spawn(job_id, request_data).object_id


@app.function(
    image=cpu_image,
    timeout=120,
    # Same container cap as the other workers; extra jobs wait in Modal's queue.
    max_containers=2,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
)
def run_probe_job(job_id: str, request_data: dict) -> None:
    """CPU worker spawned by the `probe_video` endpoint (upload direto, spec
    2026-10-18): ffprobe through a presigned GET URL, no full download."""
    request = ProbeVideoRequest.model_validate(request_data)
    run_job(
        job_id,
        "probe_video",
        lambda: execute_probe_job(request, storage=create_object_storage()),
        _make_callback_sender(),
        error_mapper=map_probe_video_error,
    )


def _spawn_probe_job(job_id: str, request_data: dict) -> str:
    return run_probe_job.spawn(job_id, request_data).object_id


# Light CPU endpoint on the default image, like process_video / cancel_job.
# Published by Modal as `...-probe-video.modal.run`.
@app.function(
    timeout=60,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
)
@modal.fastapi_endpoint(method="POST")
def probe_video(
    request: ProbeVideoJobRequest,
    token: HTTPAuthorizationCredentials = Depends(auth_scheme),
    _throttle: None = Depends(_throttle_probe_video),
) -> JobAcceptedResponse:
    _verify_bearer(token)
    _require_callback_config()
    request_data = request.to_core_request().model_dump(mode="json")
    return _accept(request.job_id, lambda: _spawn_probe_job(request.job_id, request_data))


def _cancel_function_call(call_id: str) -> None:
    modal.FunctionCall.from_id(call_id).cancel()


@app.function(
    image=cpu_image,
    timeout=60,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
)
@modal.fastapi_endpoint(method="POST")
def download_youtube(
    request: DownloadYouTubeJobRequest,
    token: HTTPAuthorizationCredentials = Depends(auth_scheme),
    _throttle: None = Depends(_throttle_download_youtube),
) -> JobAcceptedResponse:
    _verify_bearer(token)
    # RNF-SEC-06 (SSRF): non-YouTube host is a sync 400, before any job exists.
    try:
        assert_youtube_host(request.url)
    except YouTubeInvalidHostError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    _require_callback_config()
    request_data = request.to_core_request().model_dump(mode="json")
    return _accept(request.job_id, lambda: _spawn_download_job(request.job_id, request_data))


# Adendo 1 (M1): called by the app (best effort) right after it marks a job
# as timed_out. Light CPU function on the default image, like process_video.
@app.function(
    timeout=60,
    secrets=[modal.Secret.from_name("ai-podcast-clipper-secret")],
)
@modal.fastapi_endpoint(method="POST")
def cancel_job(
    request: CancelJobRequest,
    token: HTTPAuthorizationCredentials = Depends(auth_scheme),
    _throttle: None = Depends(_throttle_cancel_job),
) -> CancelJobResponse:
    _verify_bearer(token)
    body = cancel_registered_job(request.job_id, _job_registry(), _cancel_function_call)
    return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=CancelJobResponse(**body).model_dump())


@app.local_entrypoint()
def main():
    import requests

    url = process_video.get_web_url()

    # Async contract: answers 202 and the result arrives at
    # BACKEND_WEBHOOK_URL. s3_key must follow RNF-SEC-19's format.
    payload = {
        "s3_key": "youtube/00000000-0000-4000-8000-000000000000/original.mp4",
        "preset": "HORMOZI",
        "job_id": "manual_entrypoint_test",
    }

    headers = {
        "Content-Type": "application/json",
        "Authorization": "Bearer 123123",
    }

    response = requests.post(url, json=payload, headers=headers)
    response.raise_for_status()
    result = response.json()
    print(result)
