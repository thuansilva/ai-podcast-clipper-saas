"""Shared "is this a public https URL?" rule for production guards.

Used by `core/storage/factory.py` (`S3_ENDPOINT_URL`) and
`core/backend_jobs.py` (`BACKEND_WEBHOOK_URL`) when `APP_ENV=production`.
Same rule set as the frontend's `assertStorageEndpointAllowed`
(`ai-podcast-clipper-frontend/src/infrastructure/storage/storage-endpoint-guard.ts`):
rejects `localhost`, loopback/private/link-local IPs, internal hostname
suffixes (`.local`/`.internal`/`.localhost`), a bare hostname with no dot
(e.g. a docker-compose service name) and any non-`https://` scheme.
"""

import ipaddress
from typing import Optional
from urllib.parse import urlparse

_INTERNAL_HOST_SUFFIXES = (".localhost", ".local", ".internal")


def _is_private_or_loopback_ip(host: str) -> bool:
    """`urlparse(...).hostname` already strips IPv6 brackets and lowercases
    the host, so IPv4 and IPv6 literals both parse here."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_private or address.is_loopback or address.is_link_local


def unsafe_host_reason(hostname: str) -> Optional[str]:
    host = hostname.lower()
    if host == "localhost":
        return "host é localhost"
    if any(host.endswith(suffix) for suffix in _INTERNAL_HOST_SUFFIXES):
        return "host é um nome interno/de rede local"
    if _is_private_or_loopback_ip(host):
        return "host é um IP de loopback/privado/link-local"
    if ":" not in host and "." not in host:
        return "host é um nome sem domínio (ex.: serviço do docker-compose)"
    return None


def unsafe_public_https_url_reason(url: str) -> Optional[str]:
    """`None` when `url` is an https URL to a public host, otherwise a short
    human-readable reason (in Portuguese, like the existing guard messages)."""
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.hostname:
        return "não é uma URL válida"
    reason = unsafe_host_reason(parsed.hostname)
    if reason is None and parsed.scheme != "https":
        reason = "protocolo precisa ser https"
    return reason
