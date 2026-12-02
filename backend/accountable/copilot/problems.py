"""What can stop the Copilot, in the words Z18 gives, and how OpenRouter's errors map onto them.

The words are in shared/copilot-problems.json, which the frontend's own copy is tested against.
"""

import json
from typing import Any

from accountable import db

_SHARED = json.loads((db.ROOT / "shared" / "copilot-problems.json").read_text())
MESSAGES: dict[str, str] = _SHARED["messages"]


class Problem(Exception):
    """Something that stops the work. It holds a code and nothing from OpenRouter's reply or the request."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code

    @property
    def text(self) -> str:
        return MESSAGES[self.code]


def event(code: str) -> dict[str, Any]:
    """The stream's problem event for a code."""
    return {"type": "problem", "code": code, "text": MESSAGES[code]}


def from_reply(status: int, body: object) -> str:
    """The code for an error reply from OpenRouter, told apart by its status and what its message says."""
    message = _message(body).lower()
    if status in (401, 403):
        return "key_refused"
    if status == 402:
        return "no_credit"
    if status == 429:
        return _limit(message)
    if status < 500 and _says_no_tools(message):
        return "no_tools"
    return "unreachable"


def _message(body: object) -> str:
    error = body.get("error") if isinstance(body, dict) else None
    message = error.get("message") if isinstance(error, dict) else None
    return message if isinstance(message, str) else ""


def _limit(message: str) -> str:
    if "per-day" in message or "per day" in message or "daily" in message:
        return "rate_day"
    if "per-min" in message or "per minute" in message or "a minute" in message:
        return "rate_minute"
    return "rate_unknown"


def _says_no_tools(message: str) -> bool:
    return "tool" in message and any(word in message for word in ("support", "does not", "doesn't", "no endpoints"))
