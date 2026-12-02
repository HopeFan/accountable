import asyncio
import json
import logging
import time
from pathlib import Path

import httpx
import pytest
from accountable import settings
from accountable.copilot import model, problems
from accountable.copilot.model import Model
from copilot_model import KEY, ScriptedModel, calls, refusal, text

CASES = json.loads((Path(__file__).resolve().parents[2] / "shared" / "copilot-problems.json").read_text())
SETTINGS = settings.Copilot(api_key=KEY, model="vendor/some-model:free", base_url="https://model.example/api/v1")
TOOLS = [{"type": "function", "function": {"name": "search"}}]
MESSAGES = [{"role": "user", "content": "Hello"}]


def ask(script: ScriptedModel, copilot: settings.Copilot = SETTINGS):
    return asyncio.run(Model(copilot, script.transport).complete(MESSAGES, TOOLS))


def problem_of(script: ScriptedModel, copilot: settings.Copilot = SETTINGS) -> str:
    with pytest.raises(problems.Problem) as stopped:
        ask(script, copilot)
    return stopped.value.code


def test_a_reply_with_text():
    reply = ask(ScriptedModel(text("  Four deals close.  ")))
    assert (reply.text, reply.calls) == ("Four deals close.", [])


def test_a_reply_with_tool_calls():
    reply = ask(ScriptedModel(calls(("list_deals", {"stage": "proposal"}), ("get_dashboard", {}))))
    assert [(call.name, json.loads(call.arguments)) for call in reply.calls] == [
        ("list_deals", {"stage": "proposal"}),
        ("get_dashboard", {}),
    ]
    assert reply.text is None


def test_a_reply_with_both_keeps_both():
    reply = ask(ScriptedModel(calls(("get_dashboard", {}), words="Let me look.")))
    assert reply.text == "Let me look."
    assert len(reply.calls) == 1


def test_arguments_that_are_not_json_are_handed_on_as_the_model_wrote_them():
    reply = ask(ScriptedModel(calls(("list_deals", "{not json"))))
    assert reply.calls[0].arguments == "{not json"


def test_the_request_goes_to_the_settings_address_with_its_model_and_the_key_in_the_header_only():
    script = ScriptedModel(text("Hi"))
    ask(script)
    [request] = script.requests
    assert str(request.url) == "https://model.example/api/v1/chat/completions"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert KEY not in request.content.decode()
    assert script.sent()["model"] == "vendor/some-model:free"
    assert script.sent()["tools"] == TOOLS


def test_no_key_is_found_before_any_call():
    script = ScriptedModel(text("never"))
    assert problem_of(script, settings.Copilot(api_key=None)) == "no_key"
    assert script.requests == []


@pytest.mark.parametrize("case", CASES["replies"], ids=lambda case: case["name"])
def test_each_error_reply_is_the_problem_it_says(case):
    assert problem_of(ScriptedModel(refusal(case["status"], case["body"]))) == case["code"]


@pytest.mark.parametrize(
    "failure",
    [httpx.ConnectError("no route"), httpx.ReadTimeout("too slow"), httpx.RemoteProtocolError("cut off")],
    ids=["connection", "timeout", "cut off"],
)
def test_a_connection_failure_or_a_timeout_is_unreachable(failure):
    assert problem_of(ScriptedModel(failure)) == "unreachable"


def test_a_call_waits_60_seconds_and_a_stalled_one_ends_as_unreachable(monkeypatch):
    assert model.WAIT_SECONDS == 60

    async def stalls(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return httpx.Response(200, json=text("Too late."))

    monkeypatch.setattr(model, "WAIT_SECONDS", 0.05)
    started = time.monotonic()
    with pytest.raises(problems.Problem) as stopped:
        asyncio.run(Model(SETTINGS, httpx.MockTransport(stalls)).complete(MESSAGES, TOOLS))
    assert stopped.value.code == "unreachable"
    assert time.monotonic() - started < 2


@pytest.mark.parametrize("reply", [{}, {"choices": []}, {"choices": [{}]}, "text", None])
def test_a_reply_of_the_wrong_shape_is_unreachable(reply):
    assert problem_of(ScriptedModel(reply)) == "unreachable"


def test_a_reply_that_is_not_json_is_unreachable():
    def not_json(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<html>")

    with pytest.raises(problems.Problem) as stopped:
        asyncio.run(Model(SETTINGS, httpx.MockTransport(not_json)).complete(MESSAGES, TOOLS))
    assert stopped.value.code == "unreachable"


def test_nothing_of_a_failure_reaches_the_exception_or_the_logs(caplog):
    caplog.set_level(logging.DEBUG)
    body = {"error": {"message": f"Bad key {KEY} sent as Bearer {KEY}"}}
    for status in (401, 402, 429, 500):
        script = ScriptedModel(refusal(status, body))
        with pytest.raises(problems.Problem) as stopped:
            ask(script)
        assert KEY not in repr(stopped.value) + str(stopped.value) + str(stopped.value.text)
        assert stopped.value.__cause__ is None
        assert stopped.value.__suppress_context__ or stopped.value.__context__ is None
    assert KEY not in caplog.text
    assert "Bad key" not in caplog.text


def test_every_code_has_its_words():
    assert set(CASES["messages"]) == set(problems.MESSAGES)
    assert {case["code"] for case in CASES["replies"]} <= set(problems.MESSAGES)
