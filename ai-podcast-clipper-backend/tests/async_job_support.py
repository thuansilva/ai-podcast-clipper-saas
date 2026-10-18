"""Test helpers for the async job contract (spec 2026-10-17).

Since /process_video and /download_youtube answer 202 and report the outcome
through the signed callback, tests that used to read the HTTP response now
run the job (inline) and read the captured callback payload instead.
"""

from __future__ import annotations

import itertools
import warnings
from typing import Any, List
from unittest.mock import patch

_ids = itertools.count(1)


def new_job_id(prefix: str = "test") -> str:
    """Unique per call: a repeated job_id would be `already_accepted`."""
    return f"{prefix}_{next(_ids):08d}"


class RecordingSender:
    def __init__(self) -> None:
        self.sent: List[dict] = []

    def send(self, payload: dict) -> bool:
        self.sent.append(payload)
        return True

    @property
    def last(self) -> dict:
        assert self.sent, "no callback was sent"
        return self.sent[-1]

    def last_result(self) -> dict:
        payload = self.last
        assert payload["status"] == "succeeded", payload
        return payload["result"]

    def last_error(self) -> dict:
        payload = self.last
        assert payload["status"] == "failed", payload
        return payload["error"]


class InlineJobExecutor:
    """Runs the job inside the request (deterministic tests). The real
    BackgroundJobExecutor is covered by tests/test_backend_jobs.py and the
    TestLocalAsyncJobs integration tests."""

    def submit(self, job, handle=None):
        from core.backend_jobs import LocalJobHandle

        handle = handle or LocalJobHandle()
        if not handle.is_cancelled():
            job()
        return handle


def raw_modal(obj: Any):
    """Plain function behind a Modal decorator (`_get_raw_f`, private API)."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for name in ("_get_raw_f", "get_raw_f"):
            getter = getattr(obj, name, None)
            if callable(getter):
                return getter()
    return obj


def run_main_download_worker(request, job_id: str = "dl_worker_0001") -> dict:
    import main

    sender = RecordingSender()
    with patch.object(main, "_make_callback_sender", lambda: sender):
        raw_modal(main.run_download_job)(job_id, request.model_dump(mode="json"))
    return sender.last


def run_main_process_worker(clipper, request, job_id: str = "proc_worker_0001") -> dict:
    import main

    underlying = (
        main.AiPodcastClipper._get_user_cls()
        if hasattr(main.AiPodcastClipper, "_get_user_cls")
        else main.AiPodcastClipper
    )
    sender = RecordingSender()
    with patch.object(main, "_make_callback_sender", lambda: sender):
        raw_modal(underlying.run_process_job)(clipper, job_id, request.model_dump(mode="json"))
    return sender.last
