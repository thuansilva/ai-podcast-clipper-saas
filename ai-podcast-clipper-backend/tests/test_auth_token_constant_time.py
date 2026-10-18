"""RNF-SEC-07 — bearer token comparison must be constant-time.

The two Modal-side auth checks (main.process_video and main.download_youtube)
used `token.credentials != os.environ.get("AUTH_TOKEN")`, whose run time
depends on how many leading characters match (timing attack). They must go
through `hmac.compare_digest`, while preserving the existing semantics: wrong
token -> 401, missing/empty AUTH_TOKEN -> 401 (never "open"), empty bearer ->
401, and a non-ASCII bearer must be a clean 401 (str `compare_digest` raises
TypeError on non-ASCII, which would surface as a 500).

The equivalent case for `local_server.verify_auth_token` lives in
`tests/test_local_server.py` instead of here: `local_server.py` does
compatibility monkey-patching of pyannote/whisperx/torch at import time, so
importing it requires torch/torchaudio to be installed. This file is
collected by the lean `backend` CI job (only `requirements-test.txt`, no
torch) via `pytest --ignore=tests/test_local_server.py`, so it must not
import `local_server` — doing so breaks collection for the whole job with a
`ModuleNotFoundError` (missing `uvicorn`), not just this file.
"""

import hmac
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

import main
from core.backend_jobs import InMemoryJobRegistry
from core.schemas import DownloadYouTubeJobRequest, ProcessVideoJobRequest, ProcessVideoResponse
from tests.async_job_support import new_job_id, raw_modal
from tests.manual_cuts_fixture import load_manual_cuts_payload

SECRET = "test-secret"


def _creds(value: str) -> HTTPAuthorizationCredentials:
    return HTTPAuthorizationCredentials(scheme="Bearer", credentials=value)


_raw = raw_modal


def _call_main_process_video(token: str) -> None:
    # Async contract (spec 2026-10-17): process_video is a plain @app.function
    # endpoint now (the GPU class only has the worker method).
    payload = load_manual_cuts_payload()
    payload["job_id"] = new_job_id("proc")
    request = ProcessVideoJobRequest.model_validate(payload)
    _raw(main.process_video)(request=request, token=_creds(token))


def _call_main_download_youtube(token: str) -> None:
    endpoint = main.download_youtube
    if hasattr(endpoint, "local"):
        endpoint = endpoint.local
    else:
        endpoint = _raw(endpoint)
    req = DownloadYouTubeJobRequest(url="https://www.youtube.com/watch?v=xyz", job_id=new_job_id("dl"))
    endpoint(request=req, token=_creds(token))


CALLERS = pytest.mark.parametrize(
    "call",
    [_call_main_process_video, _call_main_download_youtube],
    ids=["main.process_video", "main.download_youtube"],
)


@pytest.fixture(autouse=True)
def _stub_side_effects(monkeypatch: pytest.MonkeyPatch):
    """Authorized calls must not reach S3/GPU/yt-dlp (nor Modal: the
    registry and the spawn are stubbed; the webhook config is present so an
    authorized call gets past the fail-fast config check)."""
    monkeypatch.setenv("BACKEND_WEBHOOK_URL", "http://localhost:3000/api/webhooks/backend-jobs")
    monkeypatch.setenv("BACKEND_WEBHOOK_SECRET", "whsec-test-0123456789abcdef0123456789")
    registry = InMemoryJobRegistry()
    monkeypatch.setattr(main, "_job_registry", lambda: registry)
    monkeypatch.setattr(main, "_spawn_process_job", MagicMock())
    monkeypatch.setattr(main, "_spawn_download_job", MagicMock())
    monkeypatch.setattr(
        main,
        "run_video_processing_pipeline",
        MagicMock(return_value=ProcessVideoResponse(file_id="x", clips=[])),
    )
    monkeypatch.setattr(
        main,
        "download_youtube_to_s3",
        MagicMock(
            return_value={"s3_key": "youtube/x/original.mp4", "title": "t", "duration": 1, "thumbnail": None}
        ),
    )


@pytest.fixture
def compare_digest_spy(monkeypatch: pytest.MonkeyPatch):
    real = hmac.compare_digest
    spy = MagicMock(side_effect=real)
    monkeypatch.setattr(hmac, "compare_digest", spy)
    return spy


def _assert_401(call, token: str) -> None:
    with pytest.raises(HTTPException) as exc_info:
        call(token)
    assert exc_info.value.status_code == 401


@CALLERS
def test_correct_token_is_accepted_via_compare_digest(call, monkeypatch, compare_digest_spy):
    monkeypatch.setenv("AUTH_TOKEN", SECRET)
    call(SECRET)  # must not raise
    compare_digest_spy.assert_called()


@CALLERS
def test_wrong_token_is_rejected_via_compare_digest(call, monkeypatch, compare_digest_spy):
    monkeypatch.setenv("AUTH_TOKEN", SECRET)
    _assert_401(call, "wrong-token")
    compare_digest_spy.assert_called()


@CALLERS
def test_rejects_any_token_when_auth_token_not_configured(call, monkeypatch):
    monkeypatch.delenv("AUTH_TOKEN", raising=False)
    _assert_401(call, SECRET)
    _assert_401(call, "")


@CALLERS
def test_rejects_empty_token_when_auth_token_is_empty(call, monkeypatch):
    monkeypatch.setenv("AUTH_TOKEN", "")
    _assert_401(call, "")


@CALLERS
def test_non_ascii_token_is_rejected_with_401_not_500(call, monkeypatch):
    monkeypatch.setenv("AUTH_TOKEN", SECRET)
    _assert_401(call, "tést-secret")
