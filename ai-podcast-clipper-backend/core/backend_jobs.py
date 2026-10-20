"""Async backend job contract shared by `main.py` (Modal) and
`local_server.py` (local GPU runner).

Spec: docs/historico/superpowers/specs/2026-10-17-backend-jobs-assincronos-webhook-spec.md

Flow: the web endpoint validates the request synchronously (rate limit,
auth, schema, YouTube host), claims the `job_id` (idempotency), dispatches
the work and answers 202 right away. The work runs elsewhere (Modal
`.spawn()` / the local background worker) through `run_job`, which ALWAYS
reports the outcome to `BACKEND_WEBHOOK_URL` with an HMAC-signed callback:

    POST {BACKEND_WEBHOOK_URL}
    X-Backend-Signature: t=<unix_seconds>,v1=<hex HMAC-SHA256(secret, f"{t}.{raw_body}")>
    {"job_id", "job_type", "status": "succeeded"|"failed", "result", "error"}

Lean on purpose: no pipeline/heavy imports here (the job bodies live in
`core/job_handlers.py`), so this module is unit-tested in the light CI job.

Env vars (read by `load_callback_config`):
  - `BACKEND_WEBHOOK_URL`: full URL of the app's `/api/webhooks/backend-jobs`.
    With `APP_ENV=production` it must be https to a public host (same rule
    as `S3_ENDPOINT_URL`, see `core/url_safety.py`).
  - `BACKEND_WEBHOOK_SECRET`: shared HMAC secret (same value on the app).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import queue
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Optional, Protocol, Sequence

from core.url_safety import unsafe_public_https_url_reason

logger = logging.getLogger(__name__)

SIGNATURE_HEADER = "X-Backend-Signature"
SIGNATURE_TOLERANCE_SECONDS = 300
CALLBACK_TIMEOUT_SECONDS = 30
# 3 attempts in total: first try + 2 retries after 1 s and 4 s.
DEFAULT_RETRY_DELAYS: Sequence[float] = (1.0, 4.0)
# Adendo 1 (B4): same minimum as the app side.
MIN_WEBHOOK_SECRET_LENGTH = 32
# Adendo 1 (M3).
MAX_DETAIL_LENGTH = 2000
# Adendo 1 (M2): only these failures carry their original detail; anything
# else is reported as GENERIC 500 with the full exception only in the log.
PUBLIC_FAILURE_STATUSES = frozenset({400, 403, 404, 422})


def generic_internal_error_detail(job_id: str) -> str:
    return f"Erro interno no processamento (ref: {job_id})"


class JobFailure(Exception):
    """A job outcome to report as `failed` with an explicit HTTP-like status
    (same `status_code`/`detail` the synchronous endpoint used to answer)."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


# ---------------------------------------------------------------- signature
def sign_body(body: bytes, secret: str, timestamp: int) -> str:
    digest = hmac.new(
        secret.encode("utf-8"), str(timestamp).encode("ascii") + b"." + body, hashlib.sha256
    ).hexdigest()
    return f"t={timestamp},v1={digest}"


def verify_signature(
    body: bytes,
    header: Optional[str],
    secret: str,
    *,
    now: int,
    tolerance: int = SIGNATURE_TOLERANCE_SECONDS,
) -> bool:
    """Mirror of the app-side check (kept here for tests and tooling)."""
    if not header:
        return False
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    t, v1 = parts.get("t"), parts.get("v1")
    if not t or not v1 or not t.isdigit():
        return False
    if abs(now - int(t)) > tolerance:
        return False
    expected = sign_body(body, secret, int(t)).split("v1=", 1)[1]
    return hmac.compare_digest(expected.encode("ascii"), v1.encode("ascii", "ignore"))


# ---------------------------------------------------------------- payloads
def build_success_payload(job_id: str, job_type: str, result: dict) -> dict:
    return {"job_id": job_id, "job_type": job_type, "status": "succeeded", "result": result, "error": None}


def build_failure_payload(job_id: str, job_type: str, status_code: int, detail: str) -> dict:
    return {
        "job_id": job_id,
        "job_type": job_type,
        "status": "failed",
        "result": None,
        "error": {"status_code": status_code, "detail": str(detail)[:MAX_DETAIL_LENGTH]},
    }


def _public_failure_payload(job_id: str, job_type: str, failure: "JobFailure") -> dict:
    if failure.status_code in PUBLIC_FAILURE_STATUSES:
        return build_failure_payload(job_id, job_type, failure.status_code, failure.detail)
    return build_failure_payload(job_id, job_type, 500, generic_internal_error_detail(job_id))


def serialize_payload(payload: Mapping[str, Any]) -> bytes:
    """Compact UTF-8 JSON. The signature covers exactly these bytes.
    Lone surrogates (e.g. from a mis-decoded filename) are replaced instead of
    raising (Adendo 1, B3)."""
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8", errors="replace")


def _serialize_or_minimal_failure(payload: Mapping[str, Any]) -> bytes:
    try:
        return serialize_payload(payload)
    except Exception:  # noqa: BLE001 — e.g. a non-JSON value inside `result`
        job_id = str(payload.get("job_id", ""))
        logger.exception("backend job %s: payload not serializable, sending minimal failure", job_id)
        return serialize_payload(
            build_failure_payload(job_id, str(payload.get("job_type", "")), 500, generic_internal_error_detail(job_id))
        )


# ---------------------------------------------------------------- config
class CallbackConfigError(ValueError):
    pass


@dataclass(frozen=True)
class CallbackConfig:
    url: str
    secret: str


def load_callback_config(env: Mapping[str, str] = os.environ) -> CallbackConfig:
    url = (env.get("BACKEND_WEBHOOK_URL") or "").strip()
    secret = env.get("BACKEND_WEBHOOK_SECRET") or ""
    if not url or not secret:
        raise CallbackConfigError(
            "BACKEND_WEBHOOK_URL e BACKEND_WEBHOOK_SECRET precisam estar configurados "
            "para o backend avisar o app quando um job termina."
        )
    if len(secret) < MIN_WEBHOOK_SECRET_LENGTH:
        # Fail closed (Adendo 1, B4). Never echo the secret.
        raise CallbackConfigError(
            f"BACKEND_WEBHOOK_SECRET precisa ter pelo menos {MIN_WEBHOOK_SECRET_LENGTH} caracteres."
        )
    if env.get("APP_ENV") == "production":
        reason = unsafe_public_https_url_reason(url)
        if reason is not None:
            raise CallbackConfigError(
                f'APP_ENV="production": BACKEND_WEBHOOK_URL inválido ({url!r}): {reason}. '
                "Em produção, use a URL pública https:// do app."
            )
    return CallbackConfig(url=url, secret=secret)


# ---------------------------------------------------------------- sender
HttpPost = Callable[[str, bytes, Mapping[str, str], float], int]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect (Adendo 1, B4): a 3xx would re-send the signed
    body to wherever `Location` points. Returning None makes urllib raise
    HTTPError with the 3xx code, which the sender treats as a final failure."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirect)


def _urllib_post(url: str, body: bytes, headers: Mapping[str, str], timeout: float) -> int:
    request = urllib.request.Request(url, data=body, headers=dict(headers), method="POST")
    try:
        with _NO_REDIRECT_OPENER.open(request, timeout=timeout) as response:  # noqa: S310 (URL from config)
            return response.status
    except urllib.error.HTTPError as e:
        return e.code


class CallbackSender:
    def __init__(
        self,
        config: CallbackConfig,
        *,
        http_post: HttpPost = _urllib_post,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.time,
        retry_delays: Sequence[float] = DEFAULT_RETRY_DELAYS,
    ):
        self.config = config
        self._post = http_post
        self._sleep = sleep
        self._clock = clock
        self._retry_delays = tuple(retry_delays)

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "CallbackSender":
        return cls(load_callback_config(env))

    def send(self, payload: Mapping[str, Any]) -> bool:
        """True on 2xx. Retries network errors and 5xx; never retries 4xx
        (the app rejected the callback for good: bad signature, unknown job...)."""
        body = _serialize_or_minimal_failure(payload)
        attempts = len(self._retry_delays) + 1
        for attempt in range(attempts):
            headers = {
                "Content-Type": "application/json",
                # Fresh timestamp per attempt so a retry never falls outside the
                # app's 300 s window.
                SIGNATURE_HEADER: sign_body(body, self.config.secret, int(self._clock())),
            }
            try:
                status = self._post(self.config.url, body, headers, CALLBACK_TIMEOUT_SECONDS)
            except Exception as e:  # network error: retry
                logger.warning("backend job callback attempt %d failed: %s", attempt + 1, e)
                status = None
            if status is not None:
                if 200 <= status < 300:
                    return True
                if 300 <= status < 500:
                    # 3xx (redirect not followed) and 4xx are final.
                    logger.error("backend job callback rejected with %d (job %s)", status, payload.get("job_id"))
                    return False
                logger.warning("backend job callback attempt %d got %d", attempt + 1, status)
            if attempt < attempts - 1:
                self._sleep(self._retry_delays[attempt])
        logger.error("backend job callback gave up after %d attempts (job %s)", attempts, payload.get("job_id"))
        return False


class _Sender(Protocol):
    def send(self, payload: Mapping[str, Any]) -> bool: ...


# ---------------------------------------------------------------- run_job
def _to_json_result(result: Any) -> dict:
    if hasattr(result, "model_dump"):
        return result.model_dump(mode="json")
    return dict(result)


def run_job(
    job_id: str,
    job_type: str,
    work: Callable[[], Any],
    sender: _Sender,
    *,
    error_mapper: Optional[Callable[[Exception], Optional[JobFailure]]] = None,
    is_cancelled: Callable[[], bool] = lambda: False,
) -> dict:
    """Runs `work()` and reports the outcome through `sender`.

    - success -> `succeeded` with the JSON result;
    - `JobFailure` (or a mapped error) with a public status (400/403/404/422)
      -> `failed` with its detail;
    - anything else (incl. `BaseException`, which then propagates) -> `failed`
      500 with a generic detail; the full exception only goes to the log
      (Adendo 1, M2);
    - cancelled job (`is_cancelled()` true when it ends) -> nothing is sent
      (Adendo 1, M1: the app already gave up on it).
    Delivery failure is logged, never raised (the app's timeout covers it).
    """
    payload: Optional[dict] = None
    try:
        payload = build_success_payload(job_id, job_type, _to_json_result(work()))
    except JobFailure as e:
        if e.status_code not in PUBLIC_FAILURE_STATUSES:
            logger.error("backend job %s (%s) failed: %s %s", job_id, job_type, e.status_code, e.detail)
        payload = _public_failure_payload(job_id, job_type, e)
    except Exception as e:  # noqa: BLE001 — every failure must be reported
        logger.exception("backend job %s (%s) failed", job_id, job_type)
        mapped = error_mapper(e) if error_mapper else None
        failure = mapped or JobFailure(500, "unexpected")
        payload = _public_failure_payload(job_id, job_type, failure)
    finally:
        if payload is None:
            logger.error("backend job %s (%s) aborted by BaseException", job_id, job_type)
            payload = build_failure_payload(job_id, job_type, 500, generic_internal_error_detail(job_id))
        if is_cancelled():
            logger.info("backend job %s was cancelled; no callback sent", job_id)
        else:
            try:
                sender.send(payload)
            except Exception:  # noqa: BLE001
                logger.exception("backend job %s: callback sender raised", job_id)
    return payload


# ---------------------------------------------------------------- idempotency
class JobRegistry(Protocol):
    def claim(self, job_id: str) -> bool: ...

    def release(self, job_id: str) -> None: ...

    def record(self, job_id: str, handle: Any) -> None: ...

    def get_handle(self, job_id: str) -> Any: ...


class InMemoryJobRegistry:
    """Single-process registry (local runner): job_id -> handle (the queued
    `LocalJobHandle`). Lost on restart, which only means a resent job_id after
    a restart runs again."""

    def __init__(self) -> None:
        self._jobs: dict[str, Any] = {}
        self._lock = threading.Lock()

    def claim(self, job_id: str) -> bool:
        with self._lock:
            if job_id in self._jobs:
                return False
            self._jobs[job_id] = None
            return True

    def release(self, job_id: str) -> None:
        with self._lock:
            self._jobs.pop(job_id, None)

    def record(self, job_id: str, handle: Any) -> None:
        with self._lock:
            self._jobs[job_id] = handle

    def get_handle(self, job_id: str) -> Any:
        with self._lock:
            return self._jobs.get(job_id)


class ModalDictJobRegistry:
    """Registry over a `modal.Dict` (shared by every container). `claim` uses
    `put(..., skip_if_exists=True) -> bool` (modal>=1.x), atomic server-side;
    after the spawn the entry keeps the `FunctionCall` id (`handle`) so
    `/cancel_job` can cancel it."""

    def __init__(self, store: Any):
        self._store = store

    def claim(self, job_id: str) -> bool:
        return bool(self._store.put(job_id, {"accepted_at": int(time.time()), "handle": None}, skip_if_exists=True))

    def release(self, job_id: str) -> None:
        try:
            self._store.pop(job_id)
        except KeyError:
            pass

    def record(self, job_id: str, handle: Any) -> None:
        self._store.put(job_id, {"accepted_at": int(time.time()), "handle": handle})

    def get_handle(self, job_id: str) -> Any:
        entry = self._store.get(job_id)
        return entry.get("handle") if isinstance(entry, dict) else None


def accept_job(job_id: str, registry: JobRegistry, dispatch: Callable[[], Any]) -> dict:
    """Claims `job_id` and dispatches once, recording what `dispatch` returns
    (Modal FunctionCall id / local queue handle) for `/cancel_job`. A repeated
    `job_id` is `already_accepted` and never dispatched again. If `dispatch`
    fails the claim is released (so the caller's retry can dispatch for real)
    and the error propagates."""
    if not registry.claim(job_id):
        return {"job_id": job_id, "status": "already_accepted"}
    try:
        handle = dispatch()
    except BaseException:
        registry.release(job_id)
        raise
    if handle is not None:
        registry.record(job_id, handle)
    return {"job_id": job_id, "status": "accepted"}


def cancel_job(job_id: str, registry: JobRegistry, canceller: Callable[[Any], None]) -> dict:
    """Best-effort, idempotent cancel (Adendo 1, M1). Always succeeds for the
    caller: an unknown `job_id` is claimed as a tombstone (a late dispatch of
    it becomes `already_accepted` and never runs); a known one has its handle
    cancelled; canceller errors only go to the log."""
    if registry.claim(job_id):
        logger.info("cancel_job %s: unknown job, tombstone recorded", job_id)
    else:
        handle = registry.get_handle(job_id)
        if handle is not None:
            try:
                canceller(handle)
            except Exception:  # noqa: BLE001
                logger.exception("cancel_job %s: cancel failed", job_id)
    return {"job_id": job_id, "status": "cancel_requested"}


# ---------------------------------------------------------------- local worker
class LocalJobHandle:
    """Handle of a job on the local queue. `cancel()` makes a queued job be
    dropped and a running job finish without sending any callback."""

    def __init__(self) -> None:
        self._cancelled = threading.Event()

    def cancel(self) -> None:
        self._cancelled.set()

    def is_cancelled(self) -> bool:
        return self._cancelled.is_set()


class BackgroundJobExecutor:
    """FIFO queue drained by ONE daemon thread (jobs of the same queue never
    run concurrently). Started lazily on the first submit. The local runner
    keeps two of these: one for the GPU (processing) and one for CPU jobs
    (download/probe), so a short CPU job never waits behind a long GPU one."""

    def __init__(self, name: str = "backend-job-worker") -> None:
        self._queue: "queue.Queue[tuple[LocalJobHandle, Callable[[], None]]]" = queue.Queue()
        self._thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()
        self._name = name

    def submit(self, job: Callable[[], None], handle: Optional[LocalJobHandle] = None) -> LocalJobHandle:
        handle = handle or LocalJobHandle()
        self._ensure_worker()
        self._queue.put((handle, job))
        return handle

    def _ensure_worker(self) -> None:
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._drain, name=self._name, daemon=True)
                self._thread.start()

    def _drain(self) -> None:
        while True:
            handle, job = self._queue.get()
            try:
                if handle.is_cancelled():
                    logger.info("background job dropped: cancelled while queued")
                    continue
                job()
            except Exception:  # noqa: BLE001 — a broken job must not kill the worker
                logger.exception("background job crashed")
            finally:
                self._queue.task_done()
