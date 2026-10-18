"""Unit tests for core/job_handlers.py: the job bodies shared by both runners
(download / process) and the error -> (status_code, detail) mapping, which
must reproduce exactly what the synchronous endpoints answered before the
async contract (spec 2026-10-17, section 4)."""

from unittest.mock import MagicMock

import pytest

from core import job_handlers, youtube_downloader
from core.backend_jobs import JobFailure
from core.job_handlers import (
    execute_download_job,
    execute_process_job,
    map_download_error,
    map_process_video_error,
)
from core.schemas import DownloadYouTubeRequest, ProcessVideoRequest, ProcessVideoResponse
from core.video_probe import ManualCutExceedsVideoDurationError
from tests.storage_fakes import FakeObjectStorage

KEY = "youtube/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/original.mp4"
URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


class TestMapDownloadError:
    def test_invalid_host_is_400_with_raw_message(self):
        failure = map_download_error(youtube_downloader.YouTubeInvalidHostError("bad host"))
        assert (failure.status_code, failure.detail) == (400, "bad host")

    def test_unavailable_is_404(self):
        failure = map_download_error(youtube_downloader.YouTubeVideoUnavailableError("x"))
        assert (failure.status_code, failure.detail) == (404, "YouTube video unavailable: x")

    def test_age_restricted_is_403(self):
        failure = map_download_error(youtube_downloader.YouTubeAgeRestrictedError("x"))
        assert (failure.status_code, failure.detail) == (403, "YouTube video is age-restricted: x")

    @pytest.mark.parametrize("exc", [youtube_downloader.YouTubeDownloaderError("x"), RuntimeError("x")])
    def test_anything_else_is_left_to_run_job_generic_500(self, exc):
        # Adendo 1 (M2): unknown failures are never mapped with their text;
        # run_job turns them into the generic 500 (detail only in the log).
        assert map_download_error(exc) is None


class TestMapProcessVideoError:
    def test_manual_cut_beyond_duration_is_422(self):
        failure = map_process_video_error(ManualCutExceedsVideoDurationError("cut ends at 20s"))
        assert (failure.status_code, failure.detail) == (422, "cut ends at 20s")

    def test_anything_else_is_left_to_run_job_generic_500(self):
        assert map_process_video_error(RuntimeError("gpu oom")) is None


class TestExecuteDownloadJob:
    def test_returns_todays_response_shape(self):
        storage = FakeObjectStorage()
        downloader = MagicMock(
            return_value={"s3_key": KEY, "title": "Podcast", "duration": 212, "thumbnail": "t.jpg"}
        )
        response = execute_download_job(
            DownloadYouTubeRequest(url=URL, s3_key=KEY), storage=storage, downloader=downloader
        )
        assert response.model_dump(mode="json") == {
            "success": True,
            "s3_key": KEY,
            "title": "Podcast",
            "duration": 212,
            "thumbnail": "t.jpg",
            "remapped_ranges": None,
            "remapped_cuts": None,
        }
        assert downloader.call_args.kwargs == {
            "url": URL,
            "s3_key": KEY,
            "storage": storage,
            "time_ranges": None,
        }

    def test_generates_storage_key_when_omitted(self):
        downloader = MagicMock(
            side_effect=lambda url, s3_key, storage, time_ranges=None: {
                "s3_key": s3_key, "title": "t", "duration": 1, "thumbnail": None,
            }
        )
        response = execute_download_job(
            DownloadYouTubeRequest(url=URL), storage=FakeObjectStorage(), downloader=downloader
        )
        assert response.s3_key.startswith("youtube/") and response.s3_key.endswith("/original.mp4")
        assert DownloadYouTubeRequest(url=URL, s3_key=response.s3_key)

    def test_manual_cuts_become_time_ranges_and_remapped_cuts(self):
        downloader = MagicMock(
            return_value={
                "s3_key": KEY, "title": "P", "duration": 3600, "thumbnail": None,
                "remapped_ranges": [{"original_start": 8.0, "original_end": 17.0, "offset_in_output": 0.0}],
            }
        )
        response = execute_download_job(
            DownloadYouTubeRequest(url=URL, s3_key=KEY, manual_cuts=[{"start": 10.0, "end": 15.0, "title": "C"}]),
            storage=FakeObjectStorage(),
            downloader=downloader,
        )
        assert downloader.call_args.kwargs["time_ranges"] == [(10.0, 15.0)]
        assert response.model_dump(mode="json")["remapped_cuts"] == [
            {"original_start": 10.0, "original_end": 15.0, "new_start": 2.0, "new_end": 7.0, "title": "C"}
        ]


class TestExecuteProcessJob:
    def test_runs_shared_pipeline_in_a_fresh_tmp_dir_and_cleans_it(self, tmp_path):
        seen = {}

        def pipeline(**kwargs):
            seen.update(kwargs)
            assert kwargs["base_dir"].is_dir()
            assert kwargs["base_dir"].parent == tmp_path
            return ProcessVideoResponse(file_id=KEY, clips=[])

        request = ProcessVideoRequest(s3_key=KEY)
        deps = dict(transcriber=object(), moments_provider=object(), storage=object(), asd_dir="/asd")
        response = execute_process_job(request, tmp_root=tmp_path, pipeline=pipeline, **deps)

        assert response.file_id == KEY
        assert seen["request"] is request
        for name, value in deps.items():
            assert seen[name] is value
        assert not seen["base_dir"].exists()

    def test_tmp_dir_is_cleaned_even_when_pipeline_fails(self, tmp_path):
        dirs = []

        def pipeline(**kwargs):
            dirs.append(kwargs["base_dir"])
            raise ManualCutExceedsVideoDurationError("too long")

        with pytest.raises(ManualCutExceedsVideoDurationError):
            execute_process_job(
                ProcessVideoRequest(s3_key=KEY),
                tmp_root=tmp_path,
                pipeline=pipeline,
                transcriber=None,
                moments_provider=None,
                storage=None,
                asd_dir="/asd",
            )
        assert dirs and not dirs[0].exists()


def test_public_host_guard_is_the_downloader_one():
    # Sync 400 check used by both endpoints before accepting a job.
    with pytest.raises(youtube_downloader.YouTubeInvalidHostError):
        job_handlers.assert_youtube_host("http://169.254.169.254/latest/meta-data/")
    job_handlers.assert_youtube_host(URL)  # does not raise


def test_job_failure_is_an_exception_with_status_and_detail():
    failure = JobFailure(404, "x")
    assert isinstance(failure, Exception)
    assert (failure.status_code, failure.detail) == (404, "x")
