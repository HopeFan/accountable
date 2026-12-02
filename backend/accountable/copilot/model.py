"""The OpenRouter client (Z15, Z16): one call, which gives the model's text or its tool calls.

Every failure becomes a Problem holding a code. Nothing from a failed reply, a header or the key
goes into an exception or a log, because OpenRouter's words can repeat what was sent.
"""

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any

import httpx

from accountable import settings
from accountable.copilot import problems

WAIT_SECONDS = 60

Message = dict[str, Any]


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: str
    """The model's own text for the arguments, which may not be valid JSON."""


@dataclass(frozen=True)
class Reply:
    text: str | None = None
    calls: list[ToolCall] = field(default_factory=list)


class Model:
    def __init__(self, copilot: settings.Copilot, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.copilot = copilot
        self.transport = transport

    async def complete(self, messages: list[Message], tools: list[dict[str, Any]]) -> Reply:
        """The model's next reply to the conversation, or a Problem."""
        if not self.copilot.api_key:
            raise problems.Problem("no_key")
        body = {"model": self.copilot.model, "messages": messages, "tools": tools}
        try:
            async with asyncio.timeout(WAIT_SECONDS):
                answer = await self._post(body)
        except (httpx.HTTPError, TimeoutError):
            raise problems.Problem("unreachable") from None
        if answer.status_code >= 400:
            raise problems.Problem(problems.from_reply(answer.status_code, _json(answer)))
        return _reply(_json(answer))

    async def _post(self, body: dict[str, Any]) -> httpx.Response:
        headers = {"Authorization": f"Bearer {self.copilot.api_key}"}
        async with httpx.AsyncClient(transport=self.transport, timeout=WAIT_SECONDS) as client:
            return await client.post(f"{self.copilot.base_url}/chat/completions", json=body, headers=headers)


def _json(answer: httpx.Response) -> object:
    try:
        return answer.json()
    except ValueError:
        return None


def _reply(body: object) -> Reply:
    message = _first_message(body)
    text = message.get("content")
    raw_calls = message.get("tool_calls")
    calls = [_call(raw, number) for number, raw in enumerate(raw_calls if isinstance(raw_calls, list) else [])]
    return Reply(text=text.strip() if isinstance(text, str) and text.strip() else None, calls=calls)


def _first_message(body: object) -> dict[str, Any]:
    choices = body.get("choices") if isinstance(body, dict) else None
    first = choices[0] if isinstance(choices, list) and choices else None
    message = first.get("message") if isinstance(first, dict) else None
    if not isinstance(message, dict):
        raise problems.Problem("unreachable")
    return message


def _call(raw: object, number: int) -> ToolCall:
    function = raw.get("function") if isinstance(raw, dict) else None
    function = function if isinstance(function, dict) else {}
    arguments = function.get("arguments")
    return ToolCall(
        id=str(raw.get("id") or f"call-{number}") if isinstance(raw, dict) else f"call-{number}",
        name=str(function.get("name", "")),
        arguments=arguments if isinstance(arguments, str) else json.dumps(arguments or {}),
    )
