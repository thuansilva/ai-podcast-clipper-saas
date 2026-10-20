"""Wire contract of the async endpoints: `job_id` is required on
/process_video and /download_youtube (spec 2026-10-17, section 1), while the
core request models used by the pipeline stay unaware of it."""

import pytest
from pydantic import ValidationError

from core.schemas import (
    DownloadYouTubeJobRequest,
    DownloadYouTubeRequest,
    JobAcceptedResponse,
    ProcessVideoJobRequest,
    ProcessVideoRequest,
)

S3_KEY = "youtube/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/original.mp4"
URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


@pytest.mark.parametrize(
    "job_id",
    ["proc_abc12345", "dl_ckxyz123_01HABCDEF", "a" * 128, "AB-cd_09"],
)
def test_valid_job_ids_are_accepted(job_id):
    assert ProcessVideoJobRequest(s3_key=S3_KEY, job_id=job_id).job_id == job_id
    assert DownloadYouTubeJobRequest(url=URL, job_id=job_id).job_id == job_id


@pytest.mark.parametrize(
    "job_id",
    ["short7_", "a" * 129, "has space1", "slash/abc123", "dot.abc123", "abc12345\n", "", "çãoçãoçã"],
)
def test_invalid_job_ids_are_rejected(job_id):
    with pytest.raises(ValidationError):
        ProcessVideoJobRequest(s3_key=S3_KEY, job_id=job_id)
    with pytest.raises(ValidationError):
        DownloadYouTubeJobRequest(url=URL, job_id=job_id)


def test_job_id_is_required():
    with pytest.raises(ValidationError):
        ProcessVideoJobRequest(s3_key=S3_KEY)
    with pytest.raises(ValidationError):
        DownloadYouTubeJobRequest(url=URL)


def test_job_requests_keep_extra_forbid():
    with pytest.raises(ValidationError):
        ProcessVideoJobRequest(s3_key=S3_KEY, job_id="proc_abc12345", video_url="x")
    with pytest.raises(ValidationError):
        DownloadYouTubeJobRequest(url=URL, job_id="dl_abc12345", s3_bucket="b")


def test_job_requests_keep_the_core_validations():
    # Same RNF-SEC-19/18 key rules as the core models.
    with pytest.raises(ValidationError):
        ProcessVideoJobRequest(s3_key="/etc/passwd", job_id="proc_abc12345")
    with pytest.raises(ValidationError):
        DownloadYouTubeJobRequest(url=URL, s3_key="clips/x.mp4", job_id="dl_abc12345")


def test_to_core_request_strips_job_id_and_keeps_everything_else():
    req = ProcessVideoJobRequest(
        s3_key=S3_KEY,
        job_id="proc_abc12345",
        mode="manual",
        manual_cuts=[{"start": 1.0, "end": 5.0, "title": "A"}],
        preset="NONE",
    )
    core = req.to_core_request()
    assert type(core) is ProcessVideoRequest
    assert not hasattr(core, "job_id")
    assert core.model_dump() == ProcessVideoRequest(
        s3_key=S3_KEY, mode="manual", manual_cuts=[{"start": 1.0, "end": 5.0, "title": "A"}], preset="NONE"
    ).model_dump()

    dl = DownloadYouTubeJobRequest(url=URL, job_id="dl_abc12345", slice={"start": 0, "end": 300})
    core_dl = dl.to_core_request()
    assert type(core_dl) is DownloadYouTubeRequest
    assert core_dl.slice.end == 300


def test_to_core_request_keeps_language():
    req = ProcessVideoJobRequest(s3_key=S3_KEY, job_id="proc_abc12345", language="en")
    assert req.to_core_request().language == "en"


def test_core_models_still_do_not_accept_job_id():
    # The pipeline never sees job_id (spec: the endpoint layer strips it).
    with pytest.raises(ValidationError):
        ProcessVideoRequest(s3_key=S3_KEY, job_id="proc_abc12345")


@pytest.mark.parametrize("status", ["accepted", "already_accepted"])
def test_accepted_response(status):
    assert JobAcceptedResponse(job_id="proc_abc12345", status=status).model_dump() == {
        "job_id": "proc_abc12345",
        "status": status,
    }


def test_accepted_response_rejects_other_status():
    with pytest.raises(ValidationError):
        JobAcceptedResponse(job_id="proc_abc12345", status="done")


# Adendo 1 (M1): POST /cancel_job {job_id}
def test_cancel_request_validates_job_id_and_forbids_extra():
    from core.schemas import CancelJobRequest

    assert CancelJobRequest(job_id="proc_abc12345").job_id == "proc_abc12345"
    for bad in ({"job_id": "bad id!"}, {"job_id": "proc_abc12345", "x": 1}, {}):
        with pytest.raises(ValidationError):
            CancelJobRequest(**bad)


def test_cancel_response_shape():
    from core.schemas import CancelJobResponse

    assert CancelJobResponse(job_id="proc_abc12345", status="cancel_requested").model_dump() == {
        "job_id": "proc_abc12345",
        "status": "cancel_requested",
    }
    with pytest.raises(ValidationError):
        CancelJobResponse(job_id="proc_abc12345", status="accepted")
