"""Unit test for the Modal wiring in main.py (process_video).

Async contract (spec 2026-10-17): the web endpoint only dispatches; the
pipeline runs on the GPU worker `AiPodcastClipper.run_process_job`, so the
guarantees below are now asserted on the worker.

Spec section 6: the three callers (main.py, local_server.py and the pipeline
itself) must hand over the whole ProcessVideoRequest, so the auto/manual
decision lives only in core/video_pipeline.py. This test guards the Modal side.

Phase 1 (RED): main.py still calls run_video_processing_pipeline(s3_key=...,
preset=...), so `call_args.kwargs["request"]` raises KeyError until Phase 2.
"""

from unittest.mock import MagicMock

import pytest

import main
from core.schemas import ProcessVideoRequest, ProcessVideoResponse
from tests.async_job_support import run_main_process_worker
from tests.manual_cuts_fixture import load_manual_cuts_payload



def test_modal_process_video_forwards_full_request_to_shared_pipeline(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setenv("AUTH_TOKEN", "test-secret")
    request: ProcessVideoRequest = ProcessVideoRequest.model_validate(
        load_manual_cuts_payload()
    )

    fake_clipper = MagicMock()
    fake_clipper.transcriber = MagicMock()
    fake_clipper.gemini_client = MagicMock()

    pipeline = MagicMock(
        return_value=ProcessVideoResponse(file_id=request.s3_key, clips=[])
    )
    monkeypatch.setattr(main, "run_video_processing_pipeline", pipeline)

    payload = run_main_process_worker(fake_clipper, request)

    assert payload["status"] == "succeeded"
    pipeline.assert_called_once()
    forwarded: ProcessVideoRequest = pipeline.call_args.kwargs["request"]
    # Crosses the spawn boundary as JSON: an equal request, not the same object.
    assert forwarded.model_dump() == request.model_dump()
    assert forwarded.mode == "manual"


def test_modal_process_video_forwards_object_storage_to_shared_pipeline(
    monkeypatch: pytest.MonkeyPatch,
):
    # Phase 1b (D1): the Modal side hands the shared pipeline the ObjectStorage
    # built once by the container (load_model), not a bucket name.
    from tests.storage_fakes import FakeObjectStorage

    monkeypatch.setenv("AUTH_TOKEN", "test-secret")
    request: ProcessVideoRequest = ProcessVideoRequest.model_validate(
        load_manual_cuts_payload()
    )

    storage = FakeObjectStorage()
    fake_clipper = MagicMock()
    fake_clipper.transcriber = MagicMock()
    fake_clipper.gemini_client = MagicMock()
    fake_clipper.storage = storage

    pipeline = MagicMock(
        return_value=ProcessVideoResponse(file_id=request.s3_key, clips=[])
    )
    monkeypatch.setattr(main, "run_video_processing_pipeline", pipeline)

    run_main_process_worker(fake_clipper, request)

    assert pipeline.call_args.kwargs["storage"] is storage
    assert "s3_bucket" not in pipeline.call_args.kwargs


def test_modal_worker_forwards_request_language_to_shared_pipeline(
    monkeypatch: pytest.MonkeyPatch,
):
    # Idioma da transcrição: o campo `language` atravessa o spawn (JSON) e
    # chega ao pipeline compartilhado, que o repassa ao transcriber.
    monkeypatch.setenv("AUTH_TOKEN", "test-secret")
    payload = load_manual_cuts_payload()
    payload["language"] = "en"
    request = ProcessVideoRequest.model_validate(payload)

    fake_clipper = MagicMock()
    pipeline = MagicMock(return_value=ProcessVideoResponse(file_id=request.s3_key, clips=[]))
    monkeypatch.setattr(main, "run_video_processing_pipeline", pipeline)

    result = run_main_process_worker(fake_clipper, request)

    assert result["status"] == "succeeded"
    assert pipeline.call_args.kwargs["request"].language == "en"
