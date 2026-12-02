"""The Copilot's routes (Z1 to Z20): its status, a message, and a confirmation's Confirm and Cancel.

A stream says everything that can go wrong in its events, so once the token and the body are
accepted the reply is a 200 and the browser writes nothing to its console (Q2, Z18). Nothing
of a conversation or a tool's result is written to a log or to disk.
"""

import json
from collections.abc import AsyncGenerator, AsyncIterator

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from accountable import api, auth
from accountable.copilot import problems
from accountable.copilot.api_calls import AppCalls
from accountable.copilot.confirmations import Busy, ConfirmationStore
from accountable.copilot.loop import Event, Loop, Turn, apply
from accountable.copilot.model import Model
from accountable.copilot.schemas import Chat, Nothing, Status

router = APIRouter(prefix="/copilot")

# No-cache and no buffering, so a proxy gives each event as it's made and not all together at the end.
STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


@router.get("/status", response_model_exclude_none=True)
def status(request: Request) -> Status:
    copilot = request.app.state.copilot
    if copilot.api_key:
        return Status(available=True, model=copilot.model)
    return Status(available=False, model=copilot.model, problem="no_key")


@router.post("/chat")
def chat(body: Chat, request: Request, user_id: auth.CurrentUser, today: api.Today) -> StreamingResponse:
    turns = [Turn(turn.role, turn.text) for turn in body.messages]
    return _stream(_chat_events(request, user_id, today, turns))


@router.post("/confirmations/{confirmation_id}/confirm")
def confirm(confirmation_id: str, _body: Nothing, request: Request, user_id: auth.CurrentUser) -> StreamingResponse:
    return _stream(_confirm_events(request, user_id, confirmation_id))


@router.post("/confirmations/{confirmation_id}/cancel")
def cancel(confirmation_id: str, _body: Nothing, request: Request, user_id: auth.CurrentUser) -> dict[str, bool]:
    store: ConfirmationStore = request.app.state.confirmations
    store.drop(user_id, confirmation_id)
    return {"ok": True}


def _stream(events: AsyncIterator[Event]) -> StreamingResponse:
    return StreamingResponse(_lines(events), media_type="application/x-ndjson", headers=STREAM_HEADERS)


async def _lines(events: AsyncIterator[Event]) -> AsyncIterator[bytes]:
    """One JSON object a line, each given as it's made. A stream that fails unplanned just ends, and the panel says so."""
    async for event in events:
        yield (json.dumps(event, ensure_ascii=False) + "\n").encode()


async def _chat_events(request: Request, user_id: str, today, turns: list[Turn]) -> AsyncGenerator[Event, None]:
    app = request.app
    copilot = app.state.copilot
    if not copilot.api_key:
        yield problems.event("no_key")
        return
    busy: Busy = app.state.busy
    if not busy.begin(user_id):
        yield problems.event("busy")
        return
    try:
        # A new message cancels a change that was waiting for a yes (Z10).
        app.state.confirmations.drop(user_id)
        async with AppCalls(app, request.headers["authorization"]) as calls:
            loop = Loop(calls, Model(copilot, app.state.model_transport), app.state.confirmations, user_id, today)
            async for event in loop.run(turns):
                yield event
    finally:
        busy.end(user_id)


async def _confirm_events(request: Request, user_id: str, confirmation_id: str) -> AsyncIterator[Event]:
    app = request.app
    confirmation = app.state.confirmations.take(user_id, confirmation_id)
    if confirmation is None:
        yield problems.event("expired")
        return
    async with AppCalls(app, request.headers["authorization"]) as calls:
        async for event in apply(calls, confirmation):
            yield event
