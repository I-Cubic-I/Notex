"""Post external events through the local Notex CLI.

A successful receipt confirms local acceptance. Check delivery with
``notex status TARGET --run RUN_ID``. No Slack or Site token belongs here.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import warnings
from pathlib import Path
from typing import Optional
from uuid import uuid4

__all__ = ["Run", "notify"]
__version__ = "0.1.1"
# A documentation release of the SDK does not require a new Linux launcher.
CLI_VERSION = "0.1.0"

_KINDS = {"start", "info", "step", "warning", "done", "failed"}
_IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")
_PROGRESS = Optional[tuple[int, int]]


def _check_identifier(name, value):
    if not isinstance(value, str) or not _IDENTIFIER.fullmatch(value):
        raise ValueError(f"{name} must match {_IDENTIFIER.pattern}")


def _check_run(target, run, dry_run):
    if not isinstance(target, str) or not re.fullmatch(r"[^\W_][\w.-]{0,63}", target):
        raise ValueError("target must be a Notex alias of 1 to 64 characters")
    if run is not None:
        _check_identifier("run", run)
    if not isinstance(dry_run, bool):
        raise TypeError("dry_run must be a boolean")


def _failure(code, event):
    # Never include subprocess output or the supplied event text in logs.
    warnings.warn(f"Notex event not confirmed ({code})", RuntimeWarning, stacklevel=3)
    receipt = {"ok": False, "error": code}
    if "run" in event:
        receipt["runId"] = event["run"]
    if "key" in event:
        receipt["key"] = event["key"]
    return receipt


def _send(event):
    override = os.environ.get("NOTEX_CLI")
    try:
        exe = Path(override) if override is not None else Path.home() / ".local/bin/notex"
    except RuntimeError:
        return _failure("cli_unavailable", event)
    if not exe.is_absolute():
        return _failure("absolute_cli_path_required", event)

    def call(*args, data=b""):
        return subprocess.run(
            [str(exe), *args], shell=False, input=data, capture_output=True, timeout=10
        )

    try:
        # Refuse to pass any payload to the unrelated document conversion CLI.
        version = call("--version")
        if version.returncode or version.stdout.strip() != f"notex-sdk {CLI_VERSION}".encode():
            return _failure("incompatible_cli", event)
        result = call("send", "--json", data=json.dumps(event, ensure_ascii=False).encode("utf-8"))
    except subprocess.TimeoutExpired:
        return _failure("cli_timeout", event)
    except OSError:
        return _failure("cli_unavailable", event)

    if result.returncode:
        # Node may print a runtime warning before the final machine-readable code.
        error = result.stderr.strip().rsplit(b"\n", 1)[-1]
        if error in {
            b"run_closed", b"event_conflict", b"binding_inactive", b"target_unbound",
            b"invalid_input", b"setup_required", b"queue_error", b"invalid_registration",
            b"pairing_changed", b"binding_changed",
        }:
            return _failure(error.decode(), event)
        return _failure("send_failed", event)
    try:
        receipt = json.loads(result.stdout)
    except ValueError:
        return _failure("invalid_cli_response", event)
    if not (
        isinstance(receipt, dict) and receipt.get("ok") is True
        and all(isinstance(receipt.get(k), str) and receipt[k] for k in ("runId", "key", "state"))
    ):
        return _failure("invalid_cli_response", event)
    return receipt


def notify(
    title: str, *, target: str, kind: str = "info", run: Optional[str] = None,
    key: Optional[str] = None, progress: _PROGRESS = None,
    detail: Optional[str] = None, dry_run: bool = False,
) -> dict:
    """Enqueue one event or preview it with dry_run=True.

    Use a stable run and key to identify a repeated event after a restart.
    The CLI generates omitted identifiers and reserves start and finish.
    Invalid inputs raise. CLI errors issue a warning and return ok=False.
    """
    _check_run(target, run, dry_run)
    if not isinstance(kind, str) or kind not in _KINDS:
        raise ValueError("Unknown Notex event kind")
    if (not isinstance(title, str) or not title.strip() or len(title) > 100
            or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]", title)):
        raise ValueError("title must be a nonempty single line of up to 100 characters")
    event = {"target": target, "title": title, "kind": kind}
    if run is not None:
        event["run"] = run
    if key is not None:
        _check_identifier("key", key)
        if kind in ("start", "done", "failed") or key in ("start", "finish"):
            raise ValueError("Use a non-reserved key only with info, warning or step")
        event["key"] = key
    if progress is not None:
        if not (isinstance(progress, (tuple, list)) and len(progress) == 2
                and all(type(n) is int for n in progress)
                and 1 <= progress[0] <= progress[1] <= 2147483647):
            raise ValueError("progress must contain integers with 1 <= current <= total <= 2147483647")
        event["progress"] = list(progress)
    if detail is not None:
        if (not isinstance(detail, str) or len(detail) > 800
                or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]|\r(?!\n)", detail)):
            raise ValueError("detail must contain up to 800 characters")
        event["detail"] = detail
    if dry_run:
        event["dryRun"] = True
    return _send(event)


class Run:
    """Group events under one ID. Construction does not send any event."""

    def __init__(self, target: str, *, id: Optional[str] = None, dry_run: bool = False):
        _check_run(target, id, dry_run)
        self.target = target
        self.id = str(uuid4()) if id is None else id
        self.dry_run = dry_run

    def _emit(self, kind, title, detail, progress, key=None):
        return notify(title, target=self.target, kind=kind, run=self.id, key=key,
                      progress=progress, detail=detail, dry_run=self.dry_run)

    def start(self, title: str, *, detail: Optional[str] = None, progress: _PROGRESS = None) -> dict:
        return self._emit("start", title, detail, progress)

    def info(self, title: str, *, key: Optional[str] = None, progress: _PROGRESS = None,
             detail: Optional[str] = None) -> dict:
        return self._emit("info", title, detail, progress, key)

    def step(self, title: str, *, key: Optional[str] = None, progress: _PROGRESS = None,
             detail: Optional[str] = None) -> dict:
        return self._emit("step", title, detail, progress, key)

    def warning(self, title: str, *, key: Optional[str] = None, progress: _PROGRESS = None,
                detail: Optional[str] = None) -> dict:
        return self._emit("warning", title, detail, progress, key)

    def done(self, title: str, *, progress: _PROGRESS = None, detail: Optional[str] = None) -> dict:
        return self._emit("done", title, detail, progress)

    def failed(self, title: str, *, progress: _PROGRESS = None, detail: Optional[str] = None) -> dict:
        return self._emit("failed", title, detail, progress)
