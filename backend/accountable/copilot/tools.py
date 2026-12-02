"""What the Copilot can do (Z6, Z7): two fixed tables of tools, each a read or a change of one of the app's routes.

The model can ask for these and nothing else. A name outside them, or arguments that don't fit a
tool's parameters, are refused here, before any route is called (Z8).
"""

import json
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

MAX_ROWS = 50
MAX_ID = 2**31 - 1
OPEN_STAGES = ("new", "qualified", "proposal", "negotiation")
STAGES = (*OPEN_STAGES, "won", "lost")
STAGE_NAMES = {stage: stage.capitalize() for stage in STAGES}

Arguments = dict[str, Any]
Looked = dict[str, Any]
Match = Callable[[dict[str, Any], Arguments, date], bool]
Say = Callable[[Arguments, Looked], tuple[str, str]]


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    parameters: dict[str, Any]
    kind: Literal["read", "change"]
    method: Literal["GET", "POST", "PATCH"]
    path: str
    """The route, with the name of an argument in braces wherever it goes, such as /deals/{id}."""
    doing: str
    did: str
    query: tuple[str, ...] = ()
    """The arguments a read sends to its route. Any other argument of a read narrows the reply here."""
    fixed_query: Mapping[str, int] = field(default_factory=dict)
    rows: str | None = None
    """Where the reply's rows are, "" for the reply itself, to narrow and cut to 50. None passes the reply on."""
    match: Match | None = None
    noun: str = "result"
    strip: tuple[str, ...] = ()
    records: tuple[tuple[str, str], ...] = ()
    """For a change: the arguments that name a record, each with its route, read first for names and rules."""
    say: Say | None = None
    """For a change: the sentence of what will be done and the one of what was done, from the call and the records."""

    @property
    def spec(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {"name": self.name, "description": self.description, "parameters": self.parameters},
        }

    @property
    def placeholders(self) -> set[str]:
        return set(re.findall(r"{(\w+)}", self.path))


@dataclass(frozen=True)
class Narrowed:
    data: Any
    found: int | None


@dataclass(frozen=True)
class Request:
    path: str
    query: dict[str, Any]
    body: dict[str, Any]


# Parameters


def _text(description: str, *, nullable: bool = False, **limits: Any) -> dict[str, Any]:
    return {"type": ["string", "null"] if nullable else "string", "description": description, **limits}


def _id(description: str) -> dict[str, Any]:
    return {"type": "integer", "description": description, "minimum": 1, "maximum": MAX_ID}


def _day(description: str) -> dict[str, Any]:
    return {"type": "string", "description": f"{description} (YYYY-MM-DD)", "format": "date"}


def _flag(description: str) -> dict[str, Any]:
    return {"type": "boolean", "description": description}


def _choice(description: str, *values: str) -> dict[str, Any]:
    return {"type": "string", "description": description, "enum": list(values)}


def _params(*required: str, **properties: dict[str, Any]) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def check_arguments(tool: Tool, arguments: object) -> str | None:
    """Why the arguments don't fit the tool's parameters, or None when they do."""
    if not isinstance(arguments, dict):
        return "The arguments must be a JSON object."
    properties = tool.parameters["properties"]
    for name in arguments:
        if name not in properties:
            return f"{name} isn't an argument of {tool.name}."
    for name in tool.parameters["required"]:
        if arguments.get(name) is None:
            return f"{name} is required."
    for name, value in arguments.items():
        problem = _check_value(properties[name], value)
        if problem:
            return f"{name}: {problem}"
    return None


def _check_value(rule: dict[str, Any], value: object) -> str | None:
    allowed = rule["type"] if isinstance(rule["type"], list) else [rule["type"]]
    if value is None:
        return None if "null" in allowed else "can't be null."
    if not any(_is_type(kind, value) for kind in allowed):
        return f"must be {' or '.join(allowed)}."
    if "enum" in rule and value not in rule["enum"]:
        return f"must be one of {', '.join(rule['enum'])}."
    if _is_type("integer", value) and not rule.get("minimum", value) <= value <= rule.get("maximum", value):
        return f"must be from {rule['minimum']} to {rule['maximum']}."
    if isinstance(value, str):
        return _check_text(rule, value)
    return None


def _is_type(kind: str, value: object) -> bool:
    types = {"string": str, "boolean": bool, "null": type(None), "integer": int}
    # A bool is an int in Python, and no argument means true by being a 1.
    return isinstance(value, types[kind]) and not (kind == "integer" and isinstance(value, bool))


def _check_text(rule: dict[str, Any], value: str) -> str | None:
    if len(value) > rule.get("maxLength", 4000):
        return f"must be at most {rule.get('maxLength', 4000)} characters."
    if rule.get("format") == "date":
        try:
            date.fromisoformat(value)
        except ValueError:
            return "must be a date written YYYY-MM-DD."
    if rule.get("format") == "date-time":
        try:
            date.fromisoformat(value[:10])
        except ValueError:
            return "must be a date and time written YYYY-MM-DDTHH:MM:SS."
    return None


def parse_arguments(raw: str) -> object:
    """The model's text for the arguments as JSON, or a reason it isn't. No arguments is an empty object."""
    try:
        return json.loads(raw) if raw.strip() else {}
    except ValueError:
        return "The arguments weren't valid JSON."


def request_for(tool: Tool, arguments: Arguments) -> Request:
    """Where a call goes, with its query and its body."""
    path = tool.path.format(**{name: arguments[name] for name in tool.placeholders})
    rest = {name: value for name, value in arguments.items() if name not in tool.placeholders}
    if tool.method == "GET":
        return Request(path, {**{n: v for n, v in rest.items() if n in tool.query}, **tool.fixed_query}, {})
    return Request(path, {}, rest)


# Narrowing a read's reply


def narrow(tool: Tool, reply: Any, arguments: Arguments, today: date) -> Narrowed:
    """The reply as the model gets it: its filters applied, then at most 50 rows with the total (Z6)."""
    if tool.rows is None:
        data = (
            {key: value for key, value in reply.items() if key not in tool.strip} if isinstance(reply, dict) else reply
        )
        return Narrowed(data, _found(data))
    listed = reply if tool.rows == "" else reply[tool.rows]
    matched = [row for row in listed if tool.match is None or tool.match(row, arguments, today)]
    shown = matched[:MAX_ROWS]
    summary: dict[str, Any] = {"total": len(matched), "shown": len(shown)}
    if len(matched) > len(shown):
        summary["note"] = f"Only the first {len(shown)} of {len(matched)} are shown."
    data = {**summary, "rows": shown} if tool.rows == "" else {**reply, tool.rows: shown, **summary}
    return Narrowed(data, len(matched))


def _found(data: Any) -> int | None:
    if not isinstance(data, dict):
        return None
    if isinstance(data.get("total"), int):
        return data["total"]
    counts = [group.get("count") for group in data.values() if isinstance(group, dict)]
    return sum(counts) if counts and all(isinstance(count, int) for count in counts) else None


def _has(value: object, needle: object) -> bool:
    return needle is None or str(needle).lower() in str(value or "").lower()


def _is(value: object, wanted: object) -> bool:
    return wanted is None or value == wanted


def _in_range(day: str | None, arguments: Arguments, first: str, last: str) -> bool:
    if arguments.get(first) is None and arguments.get(last) is None:
        return True
    return bool(day) and arguments.get(first, "") <= day <= arguments.get(last, "9999-12-31")


def _organizations(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    return _has(row["name"], arguments.get("text")) and _has(row["industry"], arguments.get("industry"))


def _contacts(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    words = f"{row['name']} {row['email']} {row['organization_name']}"
    return (
        _has(words, arguments.get("text"))
        and _is(row["status"], arguments.get("status"))
        and _is(row["organization_id"], arguments.get("organization_id"))
    )


def _deals(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    is_open = row["stage"] in OPEN_STAGES
    late = is_open and bool(row["close_date"]) and row["close_date"] < today.isoformat()
    return (
        _has(f"{row['name']} {row['organization_name']}", arguments.get("text"))
        and _is(row["stage"], arguments.get("stage"))
        and _is(is_open, arguments.get("open"))
        and _is(row["organization_id"], arguments.get("organization_id"))
        and _in_range(row["close_date"], arguments, "close_from", "close_to")
        and _is(late, arguments.get("late"))
    )


def _products(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    return _has(f"{row['name']} {row['description']}", arguments.get("text")) and (
        not arguments.get("active_only") or row["active"]
    )


def _quotes(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    return _is(row["status"], arguments.get("status"))


def _invoices(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    return _is(row["shows_as"], arguments.get("status"))


def _bills(row: dict[str, Any], arguments: Arguments, today: date) -> bool:
    paid = bool(row["paid_on"])
    overdue = not paid and bool(row["due_date"]) and row["due_date"] < today.isoformat()
    state = "paid" if paid else "overdue" if overdue else "unpaid"
    status = arguments.get("status")
    return (status is None or status == state or (status == "unpaid" and not paid)) and _is(
        row["category"], arguments.get("category")
    )


# The sentences of the changes


def _short(value: object) -> str:
    text = str(value)
    return text if len(text) <= 60 else f"{text[:57]}..."


def _what_changes(arguments: Arguments, *skip: str) -> str:
    return ", ".join(
        f"{name.replace('_', ' ')} to {_short(value) if value is not None else 'blank'}"
        for name, value in arguments.items()
        if name not in skip
    )


def _dollars(value: int) -> str:
    return f"${value:,}"


def _add_organization(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    return f"Add the organization {arguments['name']}", f"{arguments['name']} was added."


def _edit_organization(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    name = looked["id"]["name"]
    return f"Update {name}: {_what_changes(arguments, 'id')}", f"{name} was updated."


def _add_contact(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    where = looked["organization_id"]["name"]
    return f"Add the contact {arguments['name']} to {where}", f"{arguments['name']} was added to {where}."


def _edit_contact(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    name = looked["id"]["name"]
    return f"Update {name}: {_what_changes(arguments, 'id')}", f"{name} was updated."


def _add_deal(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    where = looked["organization_id"]["name"]
    worth = _dollars(arguments["value"])
    return f"Add the deal {arguments['name']} for {where}, worth {worth}", f"{arguments['name']} was added for {where}."


def _edit_deal(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    name = looked["id"]["name"]
    return f"Update {name}: {_what_changes(arguments, 'id')}", f"{name} was updated."


def _move_deal(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    deal, target = looked["id"], arguments["stage"]
    name, was, goes = deal["name"], STAGE_NAMES[deal["stage"]], STAGE_NAMES[target]
    if deal["stage"] == target:
        return f"Move {name} to a new place in {goes}", f"{name} was moved within {goes}."
    return f"Move {name} from {was} to {goes}{_and_also(deal, target)}", f"{name} is now in {goes}."


def _and_also(deal: dict[str, Any], target: str) -> str:
    """What else a move to Won or Lost changes (S1)."""
    if target == "won":
        contact = deal.get("main_contact_name")
        customer = f", and {contact} becomes a customer" if contact else ""
        return f". It will also set the probability to 100% and the close date to today{customer}"
    if target == "lost":
        return ". It will also set the probability to 0% and the close date to today"
    return ""


def _add_activity(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    kind = arguments.get("type", "note")
    about = ""
    if "deal_id" in looked:
        about = f" on {looked['deal_id']['name']}"
    elif "contact_id" in looked:
        about = f" on {looked['contact_id']['name']}"
    return f"Add a {kind}{about}: {_short(arguments['description'])}", f"The {kind} was added{about}."


def _edit_activity(arguments: Arguments, looked: Looked) -> tuple[str, str]:
    number = arguments["id"]
    if arguments.get("follow_up_done") is True and len(arguments) == 2:
        return f"Tick off the follow-up on activity {number}", f"The follow-up on activity {number} is done."
    if arguments.get("follow_up_done") is False and len(arguments) == 2:
        return f"Mark the follow-up on activity {number} as not done", f"The follow-up on activity {number} is open."
    return f"Update activity {number}: {_what_changes(arguments, 'id')}", f"Activity {number} was updated."


# The tables

_ORGANIZATION = {
    "name": _text("The organization's name", maxLength=200),
    "website": _text("Its website", nullable=True, maxLength=500),
    "industry": _text("Its industry", nullable=True, maxLength=200),
    "notes": _text("Notes about it", nullable=True, maxLength=4000),
}
_CONTACT = {
    "name": _text("The contact's name", maxLength=200),
    "email": _text("Their email", nullable=True, maxLength=320),
    "phone": _text("Their phone", nullable=True, maxLength=100),
    "job_title": _text("Their job title", nullable=True, maxLength=200),
    "status": _choice("Their status", "lead", "qualified", "customer"),
}
_DEAL = {
    "name": _text("The deal's name", maxLength=200),
    "main_contact_id": _id("The id of the deal's main contact"),
    "value": {"type": "integer", "description": "The deal's value in whole dollars", "minimum": 0, "maximum": 10**12},
    "probability": {"type": "integer", "description": "Its probability, 0 to 100", "minimum": 0, "maximum": 100},
    "close_date": _day("When it is expected to close"),
}
_ACTIVITY = {
    "type": _choice("What kind of activity", "note", "call", "email"),
    "description": _text("What happened, or what the note says", maxLength=4000),
    "occurred_at": {"type": "string", "description": "When it happened, YYYY-MM-DDTHH:MM:SS", "format": "date-time"},
    "follow_up_date": _day("When to follow up"),
    "follow_up_done": _flag("Whether the follow-up is done"),
}
_ID_OF = {"id": _id("The record's id")}


def _read(name: str, description: str, path: str, noun: str, doing: str, did: str, **more: Any) -> Tool:
    parameters = more.pop("parameters", _params())
    return Tool(name, description, parameters, "read", "GET", path, doing, did, noun=noun, **more)


def _get(name: str, kind: str, path: str) -> Tool:
    return _read(
        name,
        f"Read one {kind} by its id, with everything the app shows about it.",
        path,
        kind,
        f"Looking up a {kind}",
        f"Looked up a {kind}",
        parameters=_params("id", **_ID_OF),
    )


def _change(
    name: str,
    description: str,
    method: Literal["POST", "PATCH"],
    path: str,
    parameters: dict[str, Any],
    say: Say,
    doing: str,
    did: str,
    records: tuple[tuple[str, str], ...] = (),
) -> Tool:
    return Tool(name, description, parameters, "change", method, path, doing, did, records=records, say=say)


READS = (
    _read(
        "search",
        "Find organizations, contacts, deals and products whose names contain the text.",
        "/search",
        "match",
        "Searching",
        "Searched",
        query=("q",),
        parameters=_params("q", q=_text("The text to find", maxLength=200)),
    ),
    _read(
        "list_organizations",
        "List organizations, narrowed by text in the name and by industry.",
        "/organizations",
        "organization",
        "Looking up organizations",
        "Looked up organizations",
        rows="",
        match=_organizations,
        parameters=_params(text=_text("Text in the name"), industry=_text("Text in the industry")),
    ),
    _read(
        "list_contacts",
        "List contacts, narrowed by text in the name, email or organization, status or organization.",
        "/contacts",
        "contact",
        "Looking up contacts",
        "Looked up contacts",
        rows="",
        match=_contacts,
        parameters=_params(
            text=_text("Text to find"),
            status=_choice("Their status", "lead", "qualified", "customer"),
            organization_id=_id("Only this organization's contacts"),
        ),
    ),
    _read(
        "list_deals",
        "List deals, narrowed by text, stage, whether open or closed, organization, close date range "
        "and whether late. Values are in whole dollars.",
        "/deals",
        "deal",
        "Looking up deals",
        "Looked up deals",
        rows="",
        match=_deals,
        parameters=_params(
            text=_text("Text in the deal's or organization's name"),
            stage=_choice("One stage", *STAGES),
            open=_flag("True for open deals, false for won and lost"),
            organization_id=_id("Only this organization's deals"),
            close_from=_day("Closing on or after"),
            close_to=_day("Closing on or before"),
            late=_flag("True for open deals past their close date"),
        ),
    ),
    _get("get_organization", "organization", "/organizations/{id}"),
    _get("get_contact", "contact", "/contacts/{id}"),
    _get("get_deal", "deal", "/deals/{id}"),
    _read(
        "get_timeline",
        "Read the newest 20 entries of an organization's, contact's or deal's timeline, from an offset.",
        "/{kind}/{id}/timeline",
        "entry",
        "Looking up the timeline",
        "Looked up the timeline",
        query=("offset",),
        fixed_query={"limit": 20},
        parameters=_params(
            "kind",
            "id",
            kind=_choice("Which kind of record", "organizations", "contacts", "deals"),
            offset={"type": "integer", "description": "Where to start", "minimum": 0, "maximum": MAX_ID},
            **_ID_OF,
        ),
    ),
    _read(
        "get_dashboard",
        "Read the dashboard's figures: follow-ups, late deals, revenue, the open pipeline.",
        "/dashboard",
        "figure",
        "Looking up the dashboard",
        "Looked up the dashboard",
    ),
    _read(
        "list_products",
        "List products on the price list, narrowed by text.",
        "/products",
        "product",
        "Looking up products",
        "Looked up products",
        rows="",
        match=_products,
        parameters=_params(text=_text("Text in the name or description"), active_only=_flag("Only active products")),
    ),
    _read(
        "list_quotes",
        "List quotes, narrowed by deal, organization and status.",
        "/quotes",
        "quote",
        "Looking up quotes",
        "Looked up quotes",
        rows="",
        match=_quotes,
        query=("deal_id", "organization_id"),
        parameters=_params(
            deal_id=_id("Only this deal's quotes"),
            organization_id=_id("Only this organization's"),
            status=_choice("Its status", "draft", "sent", "accepted", "declined"),
        ),
    ),
    _get("get_quote", "quote", "/quotes/{id}"),
    _read(
        "list_invoices",
        "List invoices, narrowed by deal, organization and status.",
        "/invoices",
        "invoice",
        "Looking up invoices",
        "Looked up invoices",
        rows="",
        match=_invoices,
        query=("deal_id", "organization_id"),
        parameters=_params(
            deal_id=_id("Only this deal's invoices"),
            organization_id=_id("Only this organization's"),
            status=_choice("What it shows as", "draft", "issued", "part_paid", "overdue", "paid", "void"),
        ),
    ),
    _get("get_invoice", "invoice", "/invoices/{id}"),
    _read(
        "list_bills",
        "List the bills the business owes, narrowed by supplier, status and category.",
        "/bills",
        "bill",
        "Looking up bills",
        "Looked up bills",
        rows="",
        match=_bills,
        query=("organization_id",),
        parameters=_params(
            organization_id=_id("Only this supplier's bills"),
            status=_choice("Its status", "paid", "unpaid", "overdue"),
            category=_choice("Its category", "software", "contractors", "travel", "office", "marketing", "other"),
        ),
    ),
    _get("get_bill", "bill", "/bills/{id}"),
    _read(
        "get_cash_flow",
        "Read the cash flow: money in and out for each month, and the forecast.",
        "/cash-flow",
        "month",
        "Looking up the cash flow",
        "Looked up the cash flow",
    ),
    _read(
        "get_aged_balances",
        "Read what customers owe, or what is owed to suppliers, by how overdue it is.",
        "/aged-balances/{which}",
        "row",
        "Looking up aged balances",
        "Looked up aged balances",
        query=("on",),
        rows="rows",
        parameters=_params(
            "which", which=_choice("Whose balances", "customers", "suppliers"), on=_day("The day to read them on")
        ),
    ),
    _read(
        "get_profit_and_loss",
        "Read profit and loss for a month, quarter or year.",
        "/books/profit-and-loss",
        "figure",
        "Looking up profit and loss",
        "Looked up profit and loss",
        query=("period", "on"),
        parameters=_params(period=_choice("The period", "month", "quarter", "year"), on=_day("A day in the period")),
    ),
    _read(
        "get_balances",
        "Read the balance of each of the books' accounts on a day.",
        "/books/balances",
        "account",
        "Looking up the balances",
        "Looked up the balances",
        query=("on",),
        parameters=_params(on=_day("The day")),
    ),
    _read(
        "list_journal_entries",
        "Read journal entries, 50 at a time, narrowed by account, dates and text.",
        "/books/entries",
        "entry",
        "Looking up journal entries",
        "Looked up journal entries",
        query=("account", "from", "to", "q", "offset"),
        fixed_query={"limit": MAX_ROWS},
        parameters=_params(
            account=_text("An account's key, as get_balances gives it"),
            **{"from": _day("From")},
            to=_day("To"),
            q=_text("Text to find"),
            offset={"type": "integer", "description": "Where to start", "minimum": 0, "maximum": MAX_ID},
        ),
    ),
    _read(
        "get_company_settings",
        "Read the company's settings: name, address, tax, payment terms.",
        "/settings",
        "setting",
        "Looking up the company settings",
        "Looked up the company settings",
        strip=("logo",),
    ),
)

CHANGES = (
    _change(
        "create_organization",
        "Add an organization.",
        "POST",
        "/organizations",
        _params("name", **_ORGANIZATION),
        _add_organization,
        "Preparing a change",
        "Prepared a change",
    ),
    _change(
        "update_organization",
        "Change an organization's details. Send only what changes.",
        "PATCH",
        "/organizations/{id}",
        _params("id", **_ID_OF, **_ORGANIZATION),
        _edit_organization,
        "Preparing a change",
        "Prepared a change",
        records=(("id", "/organizations/"),),
    ),
    _change(
        "create_contact",
        "Add a contact to an organization.",
        "POST",
        "/contacts",
        _params("name", "organization_id", organization_id=_id("The contact's organization"), **_CONTACT),
        _add_contact,
        "Preparing a change",
        "Prepared a change",
        records=(("organization_id", "/organizations/"),),
    ),
    _change(
        "update_contact",
        "Change a contact's details. Send only what changes.",
        "PATCH",
        "/contacts/{id}",
        _params("id", **_ID_OF, organization_id=_id("Move the contact to this organization"), **_CONTACT),
        _edit_contact,
        "Preparing a change",
        "Prepared a change",
        records=(("id", "/contacts/"), ("organization_id", "/organizations/")),
    ),
    _change(
        "create_deal",
        "Add a deal for an organization and its main contact, in an open stage.",
        "POST",
        "/deals",
        _params(
            "name",
            "organization_id",
            "main_contact_id",
            "value",
            "close_date",
            organization_id=_id("The deal's organization"),
            stage=_choice("Its stage, new if left out", *OPEN_STAGES),
            **_DEAL,
        ),
        _add_deal,
        "Preparing a change",
        "Prepared a change",
        records=(("organization_id", "/organizations/"), ("main_contact_id", "/contacts/")),
    ),
    _change(
        "update_deal",
        "Change a deal's details, but never its stage: use move_deal for that. Send only what changes.",
        "PATCH",
        "/deals/{id}",
        _params("id", **_ID_OF, organization_id=_id("The deal's organization"), **_DEAL),
        _edit_deal,
        "Preparing a change",
        "Prepared a change",
        records=(("id", "/deals/"), ("organization_id", "/organizations/"), ("main_contact_id", "/contacts/")),
    ),
    _change(
        "move_deal",
        "Move a deal to another stage, following the stage rules, or to another place in its column.",
        "POST",
        "/deals/{id}/move",
        _params(
            "id",
            "stage",
            **_ID_OF,
            stage=_choice("The stage to move it to", *STAGES),
            before_deal_id=_id("Put it before this deal in the column"),
        ),
        _move_deal,
        "Preparing a change",
        "Prepared a change",
        records=(("id", "/deals/"),),
    ),
    _change(
        "add_activity",
        "Add a note, call or email, to a deal or a contact.",
        "POST",
        "/activities",
        _params(
            "description", deal_id=_id("The deal it is about"), contact_id=_id("The contact it is about"), **_ACTIVITY
        ),
        _add_activity,
        "Preparing a change",
        "Prepared a change",
        records=(("deal_id", "/deals/"), ("contact_id", "/contacts/")),
    ),
    _change(
        "update_activity",
        "Change an activity, such as ticking its follow-up done or not done.",
        "PATCH",
        "/activities/{id}",
        _params("id", **_ID_OF, **_ACTIVITY),
        _edit_activity,
        "Preparing a change",
        "Prepared a change",
    ),
)

by_name: dict[str, Tool] = {tool.name: tool for tool in (*READS, *CHANGES)}
SPECS = [tool.spec for tool in (*READS, *CHANGES)]
