"""A scripted model for the Copilot's tests: an httpx transport that answers OpenRouter's route
from a list of replies in order, and keeps what it was sent. Nothing leaves the computer (Z19)."""

import json
from typing import Any

import httpx

KEY = "sk-or-test-key-1234"


def text(words: str) -> dict[str, Any]:
    return {"choices": [{"message": {"role": "assistant", "content": words}}]}


def calls(*tool_calls: tuple[str, dict[str, Any] | str], words: str | None = None) -> dict[str, Any]:
    """A reply that asks for tools: (name, arguments) pairs, the arguments as a dict or as the model's raw text."""
    made = [
        {
            "id": f"call-{number}",
            "type": "function",
            "function": {"name": name, "arguments": arguments if isinstance(arguments, str) else json.dumps(arguments)},
        }
        for number, (name, arguments) in enumerate(tool_calls)
    ]
    return {"choices": [{"message": {"role": "assistant", "content": words, "tool_calls": made}}]}


def refusal(status: int, body: Any = None) -> tuple[int, Any]:
    return status, body


class ScriptedModel:
    """Answers each request with the next reply. A request with none left is a 500, so a test
    expecting fewer rounds fails loudly."""

    def __init__(self, *replies: Any) -> None:
        self.replies = list(replies)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if not self.replies:
            return httpx.Response(500, json={"error": {"message": "the script ran out"}})
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        if isinstance(reply, tuple):
            status, body = reply
            return httpx.Response(status, json=body)
        return httpx.Response(200, json=reply)

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)

    def sent(self, number: int = -1) -> dict[str, Any]:
        """The body of the request at this place, as the model got it."""
        return json.loads(self.requests[number].content)
