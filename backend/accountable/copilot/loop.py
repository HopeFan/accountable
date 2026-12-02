"""The Copilot's work (Z16): the model's rounds as a stream of events, and what a Confirm does.

The loop never makes a change. It holds the changes the model asked for, with sentences it writes
from the calls themselves, and only `apply`, fed by a confirmation the person was shown, makes them (Z9).
"""

import itertools
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from accountable.copilot import problems, prompt, tools
from accountable.copilot.api_calls import AppCalls, RouteReply
from accountable.copilot.confirmations import Confirmation, ConfirmationStore, Held
from accountable.copilot.model import Message, Model, ToolCall

MAX_ROUNDS = 8
MAX_CHANGES = 20

Event = dict[str, Any]


@dataclass(frozen=True)
class Turn:
    role: str
    text: str


def step(number: str, name: str, kind: str, label: str, state: str, detail: str = "", summary: str = "") -> Event:
    return {
        "type": "step",
        "id": number,
        "tool": name,
        "kind": kind,
        "label": label,
        "detail": detail,
        "state": state,
        "summary": summary,
    }


def _day(value: str) -> str:
    """An ISO date as the app writes it in a sentence, such as "Dec 1"."""
    try:
        when = date.fromisoformat(value[:10])
    except ValueError:
        return value
    return f"{when:%b} {when.day}"


def _closing(arguments: dict[str, Any]) -> str | None:
    start, end = arguments.get("close_from"), arguments.get("close_to")
    if isinstance(start, str) and isinstance(end, str):
        return f"closing from {_day(start)} to {_day(end)}"
    if isinstance(start, str):
        return f"closing from {_day(start)}"
    if isinstance(end, str):
        return f"closing by {_day(end)}"
    return None


def describe(arguments: dict[str, Any]) -> str:
    """What was asked for, in a few plain words, such as "stage proposal, closing from Dec 1 to Dec 31"."""
    parts = []
    closing = _closing(arguments)
    for name, value in arguments.items():
        if name in ("close_from", "close_to"):
            if closing:
                parts.append(closing)
                closing = None
            continue
        words = "number" if name == "id" else name.removesuffix("_id").replace("_", " ")
        if isinstance(value, bool):
            parts.append(words if value else f"not {words}")
        elif isinstance(value, str) and len(value) == 10 and value[4:5] == "-" and _day(value) != value:
            parts.append(f"{words} {_day(value)}")
        else:
            parts.append(f"{words} {value}")
    return ", ".join(parts)


def plural(count: int, noun: str) -> str:
    if count == 1:
        return f"{count} {noun}"
    ending = "ies" if noun.endswith("y") and noun[-2] not in "aeiou" else "es" if noun.endswith(("s", "ch")) else "s"
    return f"{count} {noun[:-1] if ending == 'ies' else noun}{ending}"


@dataclass
class Loop:
    calls: AppCalls
    model: Model
    store: ConfirmationStore
    user_id: str
    today: date
    messages: list[Message] = field(default_factory=list)
    _steps: Any = field(default_factory=lambda: itertools.count(1))
    _asked: set[str] = field(default_factory=set)

    async def run(self, history: list[Turn]) -> AsyncIterator[Event]:
        """The events for the last message of the conversation, ending in an answer, a confirmation or a problem."""
        self.messages = [
            {"role": "system", "content": prompt.instructions(self.today, await self._name())},
            *({"role": turn.role, "content": turn.text} for turn in history),
        ]
        for _ in range(MAX_ROUNDS):
            try:
                reply = await self.model.complete(self.messages, tools.SPECS)
            except problems.Problem as stopped:
                yield problems.event(stopped.code)
                return
            if not reply.calls and reply.text:
                yield {"type": "answer", "text": reply.text}
                return
            if not reply.calls:
                self.messages.append({"role": "user", "content": "Your reply was empty. Answer, or call a tool."})
                continue
            held: list[Held] = []
            async for event in self._round(reply.text, reply.calls, held):
                yield event
            if held:
                confirmation = self.store.put(self.user_id, held)
                yield {
                    "type": "confirmation",
                    "id": confirmation.id,
                    "changes": [{"text": change.will} for change in held],
                }
                return
        yield problems.event("too_many_rounds")

    async def _name(self) -> str:
        me = await self.calls.get("/me")
        return me.data.get("name") or me.data.get("email") if me.ok and isinstance(me.data, dict) else "the person"

    async def _round(self, words: str | None, asked: list[ToolCall], held: list[Held]) -> AsyncIterator[Event]:
        self.messages.append(_assistant(words, asked))
        results: dict[str, str] = {}
        changes = [call for call in asked if _is_change(call)]
        for call in asked:
            if call not in changes:
                async for event in self._read(call, results):
                    yield event
        async for event in self._check_changes(changes, results, held):
            yield event
        self.messages.extend({"role": "tool", "tool_call_id": call.id, "content": results[call.id]} for call in asked)

    async def _read(self, call: ToolCall, results: dict[str, str]) -> AsyncIterator[Event]:
        number, arguments, tool = f"s{next(self._steps)}", *self._understood(call)
        if isinstance(arguments, str) or tool is None:
            reason = arguments if isinstance(arguments, str) else "That isn't one of the tools."
            yield step(number, call.name, "read", _label(tool, call.name, "doing"), "failed", summary=reason)
            results[call.id] = prompt.untrusted({"error": reason})
            return
        detail = describe(arguments)
        yield step(number, tool.name, "read", tool.doing, "working", detail)
        reply = await self.calls.get(*_where(tool, arguments))
        if not reply.ok:
            yield step(number, tool.name, "read", tool.doing, "failed", detail, reply.words)
            results[call.id] = prompt.untrusted({"error": reply.words})
            return
        narrowed = tools.narrow(tool, reply.data, arguments, self.today)
        found = "" if narrowed.found is None else f"{plural(narrowed.found, tool.noun)} found"
        yield step(number, tool.name, "read", tool.did, "done", detail, found)
        results[call.id] = prompt.untrusted(narrowed.data)

    async def _check_changes(
        self, changes: list[ToolCall], results: dict[str, str], held: list[Held]
    ) -> AsyncIterator[Event]:
        if len(changes) > MAX_CHANGES:
            reason = f"At most {MAX_CHANGES} changes can be asked for at once."
            yield step(f"s{next(self._steps)}", "changes", "change", "Preparing changes", "failed", summary=reason)
            results.update({call.id: prompt.untrusted({"error": reason}) for call in changes})
            return
        for call in changes:
            number, arguments, tool = f"s{next(self._steps)}", *self._understood(call)
            if isinstance(arguments, str) or tool is None:
                reason = arguments if isinstance(arguments, str) else "That isn't one of the tools."
                yield step(number, call.name, "change", _label(tool, call.name, "doing"), "failed", summary=reason)
                results[call.id] = prompt.untrusted({"error": reason})
                continue
            yield step(number, tool.name, "change", tool.doing, "working", describe(arguments))
            looked = await self._look_up(tool, arguments)
            if isinstance(looked, str):
                yield step(number, tool.name, "change", tool.doing, "failed", describe(arguments), looked)
                results[call.id] = prompt.untrusted({"error": looked})
                continue
            will, did = tool.say(arguments, looked) if tool.say else (tool.name, tool.name)
            held.append(Held(tool.name, arguments, will, did))
            yield step(number, tool.name, "change", tool.did, "done", describe(arguments), "Ready to confirm")
            results[call.id] = prompt.untrusted({"held": "Waiting for the person to confirm. Nothing is changed yet."})

    def _understood(self, call: ToolCall) -> tuple[dict[str, Any] | str, tools.Tool | None]:
        """The call's arguments, or why they can't be used, and the tool it names (Z8)."""
        tool = tools.by_name.get(call.name)
        if tool is None:
            return "That isn't one of the tools.", None
        arguments = tools.parse_arguments(call.arguments)
        reason = arguments if isinstance(arguments, str) else tools.check_arguments(tool, arguments)
        if reason or not isinstance(arguments, dict):
            return reason or "The arguments must be a JSON object.", tool
        asked = f"{call.name} {json.dumps(arguments, sort_keys=True)}"
        if asked in self._asked:
            return "You already asked for exactly this. Use the earlier result or ask for something else.", tool
        self._asked.add(asked)
        return arguments, tool

    async def _look_up(self, tool: tools.Tool, arguments: dict[str, Any]) -> tools.Looked | str:
        """The records a change names, read for their names, or why one can't be found."""
        looked: tools.Looked = {}
        for argument, route in tool.records:
            if arguments.get(argument) is None:
                continue
            reply = await self.calls.get(f"{route}{arguments[argument]}")
            if not reply.ok:
                return f"{argument} {arguments[argument]}: {reply.words}"
            looked[argument] = reply.data
        return looked


def _is_change(call: ToolCall) -> bool:
    tool = tools.by_name.get(call.name)
    return tool is not None and tool.kind == "change"


def _label(tool: tools.Tool | None, name: str, which: str) -> str:
    return getattr(tool, which) if tool else f"Asked for {name}"


def _where(tool: tools.Tool, arguments: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    request = tools.request_for(tool, arguments)
    return request.path, request.query


def _assistant(words: str | None, asked: list[ToolCall]) -> Message:
    return {
        "role": "assistant",
        "content": words,
        "tool_calls": [
            {"id": call.id, "type": "function", "function": {"name": call.name, "arguments": call.arguments}}
            for call in asked
        ],
    }


# Confirm


async def apply(calls: AppCalls, confirmation: Confirmation) -> AsyncIterator[Event]:
    """Makes a confirmation's changes in order, each as its own call, stopping at the first a route refuses (Z10)."""
    made: list[Held] = []
    for number, change in enumerate(confirmation.changes, start=1):
        tool = tools.by_name[change.tool]
        label = f"c{number}"
        yield step(label, tool.name, "change", "Making a change", "working", change.will)
        reply = await _make(calls, tool, change)
        if not reply.ok:
            yield step(label, tool.name, "change", "Making a change", "failed", change.will, reply.words)
            yield {"type": "done", "ok": False, "text": _stopped(made, change, reply, confirmation.changes[number:])}
            return
        made.append(change)
        yield step(label, tool.name, "change", "Made a change", "done", change.will)
    yield {"type": "done", "ok": True, "text": "Done. " + " ".join(change.did for change in made)}


async def _make(calls: AppCalls, tool: tools.Tool, change: Held) -> RouteReply:
    request = tools.request_for(tool, change.arguments)
    send: Callable[[str, dict[str, Any]], Awaitable[RouteReply]] = calls.post if tool.method == "POST" else calls.patch
    return await send(request.path, request.body)


def _stopped(made: list[Held], refused: Held, reply: RouteReply, untried: tuple[Held, ...]) -> str:
    parts = []
    if made:
        parts.append("Made: " + "; ".join(change.will for change in made) + ".")
    parts.append(f"Refused: {refused.will}. {reply.words}")
    if untried:
        parts.append("Not tried: " + "; ".join(change.will for change in untried) + ".")
    return "Some changes weren't made. " + " ".join(parts)
