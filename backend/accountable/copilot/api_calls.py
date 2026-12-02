"""The app's own routes, called in this process with the signed-in person's own token (Z12).

A call goes through the whole app as the browser's does: the host check, the token check, the
JSON check, the body limit and the route's own validation, and takes the write lock in the route.
"""

from dataclasses import dataclass
from typing import Any, Self

import httpx
from fastapi import FastAPI

# An address on this computer, which the local copy's token check wants (U13), whatever the person's own is.
THIS_COMPUTER = ("127.0.0.1", 50000)


@dataclass(frozen=True)
class RouteReply:
    status: int
    data: Any

    @property
    def ok(self) -> bool:
        return self.status < 400

    @property
    def words(self) -> str:
        """The route's own words for a refusal, so the model, and so the person, can be told."""
        if isinstance(self.data, dict):
            fields = self.data.get("fields")
            if isinstance(fields, dict) and fields:
                return "; ".join(f"{name}: {message}" for name, message in fields.items())
            if isinstance(self.data.get("detail"), str):
                return self.data["detail"]
        return f"The app answered {self.status}."


class AppCalls:
    def __init__(self, app: FastAPI, authorization: str) -> None:
        transport = httpx.ASGITransport(app=app, raise_app_exceptions=False, client=THIS_COMPUTER)
        self._client = httpx.AsyncClient(
            transport=transport, base_url="http://localhost/api", headers={"Authorization": authorization}
        )

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self._client.aclose()

    async def get(self, path: str, query: dict[str, Any] | None = None) -> RouteReply:
        return _reply(await self._client.get(path, params=query))

    async def post(self, path: str, body: dict[str, Any]) -> RouteReply:
        return _reply(await self._client.post(path, json=body))

    async def patch(self, path: str, body: dict[str, Any]) -> RouteReply:
        return _reply(await self._client.patch(path, json=body))


def _reply(answer: httpx.Response) -> RouteReply:
    try:
        data = answer.json()
    except ValueError:
        data = None
    return RouteReply(answer.status_code, data)
