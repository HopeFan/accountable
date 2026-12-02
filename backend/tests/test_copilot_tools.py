"""The Copilot's tools against the app's own routes, in process, as the signed-in person (Z6 to Z8, Z12)."""

import asyncio
from collections.abc import Callable
from datetime import date
from typing import Any

import pytest
from accountable import cli, db
from accountable.copilot import tools
from accountable.copilot.api_calls import AppCalls
from accountable.crm.tables import deals as deals_table
from accountable.users import TEAMMATES
from conftest import TODAY
from sqlalchemy import select


def run(api, name: str, arguments: dict[str, Any], today: date = TODAY):
    """What the model would be given for a read: the route's reply, narrowed and cut."""
    tool = tools.by_name[name]
    assert tools.check_arguments(tool, arguments) is None
    request = tools.request_for(tool, arguments)

    async def ask():
        async with AppCalls(api.app, api.headers["Authorization"]) as calls:
            return await calls.get(request.path, request.query)

    reply = asyncio.run(ask())
    assert reply.ok, reply.words
    return tools.narrow(tool, reply.data, arguments, today)


def change(api, name: str, arguments: dict[str, Any]):
    tool = tools.by_name[name]
    assert tools.check_arguments(tool, arguments) is None
    request = tools.request_for(tool, arguments)

    async def send():
        async with AppCalls(api.app, api.headers["Authorization"]) as calls:
            send_it: Callable = calls.post if tool.method == "POST" else calls.patch
            return await send_it(request.path, request.body)

    return asyncio.run(send())


def names(narrowed) -> list[str]:
    return [row["name"] for row in narrowed.data["rows"]]


# The tables


def test_there_is_a_tool_for_each_row_of_the_two_tables():
    assert {tool.name for tool in tools.READS} == {
        "search", "list_organizations", "list_contacts", "list_deals", "get_organization", "get_contact",
        "get_deal", "get_timeline", "get_dashboard", "list_products", "list_quotes", "get_quote", "list_invoices",
        "get_invoice", "list_bills", "get_bill", "get_cash_flow", "get_aged_balances", "get_profit_and_loss",
        "get_balances", "list_journal_entries", "get_company_settings",
    }  # fmt: skip
    assert {tool.name for tool in tools.CHANGES} == {
        "create_organization", "update_organization", "create_contact", "update_contact", "create_deal",
        "update_deal", "move_deal", "add_activity", "update_activity",
    }  # fmt: skip
    assert all(tool.kind == "read" and tool.method == "GET" for tool in tools.READS)
    assert all(tool.kind == "change" and tool.method != "GET" for tool in tools.CHANGES)


def test_no_tool_deletes_or_reaches_the_books_settings_or_documents():
    for tool in tools.by_name.values():
        if tool.kind == "change":
            assert tool.method in ("POST", "PATCH")
            assert tool.path.split("/")[1] in {"organizations", "contacts", "deals", "activities"}
        assert tool.path.split("/")[1] != "local"


def test_update_deal_cannot_set_the_stage():
    tool = tools.by_name["update_deal"]
    assert "stage" not in tool.parameters["properties"]
    assert tools.check_arguments(tool, {"id": 1, "stage": "won"}) == "stage isn't an argument of update_deal."


# Arguments that don't fit are refused before any route is called


@pytest.mark.parametrize(
    ("name", "arguments", "reason"),
    [
        ("list_deals", {"stage": "maybe"}, "stage: must be one of new, qualified, proposal, negotiation, won, lost."),
        ("list_deals", {"close_from": "next week"}, "close_from: must be a date written YYYY-MM-DD."),
        ("list_deals", {"organization_id": "7"}, "organization_id: must be integer."),
        ("list_deals", {"organization_id": True}, "organization_id: must be integer."),
        ("list_deals", {"open": "yes"}, "open: must be boolean."),
        ("list_deals", {"limit": 5}, "limit isn't an argument of list_deals."),
        ("get_deal", {}, "id is required."),
        ("get_deal", {"id": 0}, "id: must be from 1 to 2147483647."),
        ("get_deal", {"id": 2**40}, "id: must be from 1 to 2147483647."),
        ("get_timeline", {"kind": "invoices", "id": 1}, "kind: must be one of organizations, contacts, deals."),
        ("create_organization", {"name": None}, "name is required."),
        ("move_deal", {"id": 1, "stage": "archived"}, "stage: must be one of new, qualified, proposal, negotiation, won, lost."),
        ("create_organization", {"name": "x" * 201}, "name: must be at most 200 characters."),
    ],
)  # fmt: skip
def test_arguments_that_do_not_fit_are_refused_with_the_reason(name, arguments, reason):
    assert tools.check_arguments(tools.by_name[name], arguments) == reason


@pytest.mark.parametrize("arguments", [[], "text", 4, None])
def test_arguments_that_are_not_an_object_are_refused(arguments):
    assert tools.check_arguments(tools.by_name["get_dashboard"], arguments) == "The arguments must be a JSON object."


def test_a_name_outside_the_tables_is_not_a_tool():
    assert "delete_deal" not in tools.by_name
    assert "get_logo" not in tools.by_name


def test_the_models_text_for_arguments_is_read_as_json():
    assert tools.parse_arguments('{"id": 3}') == {"id": 3}
    assert tools.parse_arguments("") == {}
    assert tools.parse_arguments("{broken") == "The arguments weren't valid JSON."


def test_a_path_is_made_only_from_checked_arguments():
    request = tools.request_for(tools.by_name["get_timeline"], {"kind": "deals", "id": 7, "offset": 20})
    assert (request.path, request.query) == ("/deals/7/timeline", {"offset": 20, "limit": 20})
    request = tools.request_for(tools.by_name["update_deal"], {"id": 7, "value": 5})
    assert (request.path, request.body) == ("/deals/7", {"value": 5})


# Reads


def test_list_deals_filters_by_stage_open_dates_and_late(api, make):
    organization = make.organization("Harbor & Pine")
    contact = make.contact("Sam Carter", organization_id=organization)
    base = {"organization_id": organization, "main_contact_id": contact}
    make.deal("Early", stage="new", close_date=date(2026, 12, 5), **base)
    make.deal("Later", stage="proposal", close_date=date(2026, 12, 31), **base)
    make.deal("Past", stage="proposal", close_date=date(2026, 10, 1), **base)
    make.deal("Done", stage="won", close_date=date(2026, 10, 2), **base)
    other = make.organization("Other")
    make.deal("Elsewhere", stage="new", close_date=date(2026, 12, 6), organization_id=other)

    def deals(**arguments):
        return sorted(names(run(api, "list_deals", arguments)))

    assert deals(stage="proposal") == ["Later", "Past"]
    assert deals(open=True) == ["Early", "Elsewhere", "Later", "Past"]
    assert deals(open=False) == ["Done"]
    assert deals(close_from="2026-12-01", close_to="2026-12-31") == ["Early", "Elsewhere", "Later"]
    assert deals(close_from="2026-12-06") == ["Elsewhere", "Later"]
    assert deals(late=True) == ["Past"]
    assert deals(late=False) == ["Done", "Early", "Elsewhere", "Later"]
    assert deals(organization_id=other) == ["Elsewhere"]
    assert deals(text="harbor", stage="new") == ["Early"]


def test_a_list_says_its_total_and_when_it_was_cut_to_50(api, make):
    for number in range(53):
        make.deal(f"Deal {number:02}", close_date=date(2026, 12, 1))
    narrowed = run(api, "list_deals", {})
    assert narrowed.found == 53
    assert (narrowed.data["total"], narrowed.data["shown"], len(narrowed.data["rows"])) == (53, 50, 50)
    assert narrowed.data["note"] == "Only the first 50 of 53 are shown."
    assert "note" not in run(api, "list_deals", {"text": "Deal 0"}).data


def test_every_list_is_cut_to_50_with_its_total(api, make):
    for number in range(53):
        make.organization(f"Organization {number:02}")
        make.contact(f"Contact {number:02}")
        make.product(f"Product {number:02}")
    for name in ("list_organizations", "list_contacts", "list_products"):
        narrowed = run(api, name, {})
        assert (narrowed.found, narrowed.data["total"], narrowed.data["shown"]) == (53, 53, 50), name
        assert len(narrowed.data["rows"]) == 50, name
        assert narrowed.data["note"] == "Only the first 50 of 53 are shown.", name


def test_the_filters_apply_before_the_cut_so_a_match_past_row_50_is_found(api, make):
    for number in range(52):
        make.deal(f"Filler {number:02}", stage="new")
    make.deal("Needle", stage="negotiation")
    assert names(run(api, "list_deals", {"stage": "negotiation"})) == ["Needle"]


def test_the_other_lists_use_their_filters(api, make):
    first = make.organization("Harbor & Pine", industry="Hospitality")
    second = make.organization("Alder Legal", industry="Legal")
    make.contact("Sam Carter", organization_id=first, status="customer", email="sam@harbor.example")
    make.contact("Alice Abbott", organization_id=second, status="lead")
    make.product("Pro license", active=True)
    make.product("Old license", active=False)
    assert names(run(api, "list_organizations", {"industry": "legal"})) == ["Alder Legal"]
    assert names(run(api, "list_organizations", {"text": "pine"})) == ["Harbor & Pine"]
    assert names(run(api, "list_contacts", {"status": "lead"})) == ["Alice Abbott"]
    assert names(run(api, "list_contacts", {"organization_id": first})) == ["Sam Carter"]
    assert names(run(api, "list_contacts", {"text": "harbor"})) == ["Sam Carter"]
    assert sorted(names(run(api, "list_products", {"text": "license"}))) == ["Old license", "Pro license"]
    assert names(run(api, "list_products", {"active_only": True})) == ["Pro license"]


def test_quotes_invoices_and_bills_use_their_filters(billing):
    api, deal = billing.api, billing.deal
    invoice = billing.issued(billing.line("Pro license", quantity=2), deal=deal)
    draft = billing.draft(deal=deal)
    assert draft["id"] != invoice["id"]

    def by_status(status: str) -> list[int]:
        return [row["id"] for row in run(api, "list_invoices", {"status": status}).data["rows"]]

    assert by_status("issued") == [invoice["id"]]
    assert by_status("draft") == [draft["id"]]
    assert run(api, "list_invoices", {"deal_id": deal}).found == 2
    assert run(api, "list_invoices", {"deal_id": deal + 99}).found == 0
    assert run(api, "list_quotes", {"status": "accepted"}).found == 0
    assert run(api, "get_invoice", {"id": invoice["id"]}).data["id"] == invoice["id"]


def test_bills_by_status_category_and_supplier(api, make):
    supplier = make.organization("Paper Co")
    make.bill(supplier, "A-1", due_date=date(2026, 10, 1), category="office")
    make.bill(supplier, "A-2", due_date=date(2026, 12, 1), category="software")
    make.bill(supplier, "A-3", due_date=date(2026, 10, 1), category="office", paid_on=date(2026, 10, 5))

    def bills(**arguments):
        return sorted(row["bill_number"] for row in run(api, "list_bills", arguments).data["rows"])

    assert bills(status="overdue") == ["A-1"]
    assert bills(status="unpaid") == ["A-1", "A-2"]
    assert bills(status="paid") == ["A-3"]
    assert bills(category="office") == ["A-1", "A-3"]
    assert bills(organization_id=supplier) == ["A-1", "A-2", "A-3"]
    assert bills(organization_id=supplier + 99) == []


def test_the_records_the_dashboard_the_books_and_the_cash_flow_come_through(api, make):
    organization = make.organization("Harbor & Pine")
    assert run(api, "get_organization", {"id": organization}).data["name"] == "Harbor & Pine"
    assert "late_deals" in run(api, "get_dashboard", {}).data
    assert "months" in run(api, "get_cash_flow", {}).data
    assert len(run(api, "get_balances", {"on": "2026-10-31"}).data["accounts"]) == 12
    assert "period" in run(api, "get_profit_and_loss", {"period": "quarter", "on": "2026-10-31"}).data
    assert run(api, "get_aged_balances", {"which": "suppliers"}).data["rows"] == []
    assert run(api, "list_journal_entries", {"q": "nothing"}).found == 0
    assert run(api, "search", {"q": "harbor"}).found == 1


def test_the_company_settings_come_without_the_logo(api):
    settings = run(api, "get_company_settings", {}).data
    assert "company_name" in settings
    assert "logo" not in settings


def test_a_timeline_is_read_a_page_at_a_time(api, make):
    deal = make.deal("Annual support")
    for number in range(25):
        assert api.post("/api/activities", json={"deal_id": deal, "description": f"Note {number}"}).status_code == 201
    first = run(api, "get_timeline", {"kind": "deals", "id": deal})
    assert (len(first.data["entries"]), first.found) == (20, 25)
    second = run(api, "get_timeline", {"kind": "deals", "id": deal, "offset": 20})
    assert len(second.data["entries"]) == 5


def test_a_route_that_refuses_gives_its_own_words(api):
    tool = tools.by_name["get_deal"]
    request = tools.request_for(tool, {"id": 99})

    async def ask():
        async with AppCalls(api.app, api.headers["Authorization"]) as calls:
            return await calls.get(request.path)

    reply = asyncio.run(ask())
    assert reply.status == 404
    assert reply.words == api.get("/api/deals/99").json()["detail"]


def test_reads_are_made_as_the_person_and_need_their_token(api, make):
    async def ask(authorization: str):
        async with AppCalls(api.app, authorization) as calls:
            return await calls.get("/organizations")

    assert asyncio.run(ask(api.headers["Authorization"])).status == 200
    assert asyncio.run(ask("Bearer not-a-token")).status == 401
    assert asyncio.run(ask("")).status == 401


def test_the_sample_deals_closing_this_month_are_found_to_the_deal(api):
    with db.writing() as conn:
        cli.fill_sample(conn)
    today = db.local_today()
    first, last = today.replace(day=1).isoformat(), date(today.year + today.month // 12, today.month % 12 + 1, 1)
    last = date.fromordinal(last.toordinal() - 1).isoformat()
    with db.reading() as conn:
        expected = {
            row.id
            for row in conn.execute(select(deals_table))
            if row.close_date and first <= row.close_date.isoformat() <= last
        }
    found = run(api, "list_deals", {"close_from": first, "close_to": last}, today)
    assert expected
    assert {row["id"] for row in found.data["rows"]} == expected
    assert found.found == len(expected)


# Changes


def test_a_created_organization_contact_and_deal_are_the_persons_own(api, sign_in_as):
    sign_in_as(TEAMMATES[1].id)
    org = change(api, "create_organization", {"name": "Fernhill", "industry": "Health"})
    assert org.status == 201, org.data
    contact = change(api, "create_contact", {"name": "Ines", "organization_id": org.data["id"], "status": "lead"})
    assert contact.status == 201, contact.data
    deal = change(
        api,
        "create_deal",
        {
            "name": "Service",
            "organization_id": org.data["id"],
            "main_contact_id": contact.data["id"],
            "value": 5000,
            "close_date": "2026-12-31",
        },
    )
    assert deal.status == 201, deal.data
    for kind, reply in (("organizations", org), ("contacts", contact), ("deals", deal)):
        record = api.get(f"/api/{kind}/{reply.data['id']}").json()
        assert record["created_by"]["id"] == TEAMMATES[1].id
        assert record["updated_by"]["id"] == TEAMMATES[1].id


def test_an_edit_sends_only_what_was_given(api, make):
    organization = make.organization("Harbor & Pine", industry="Hospitality", notes="Keep")
    edited = change(api, "update_organization", {"id": organization, "industry": "Retail"})
    assert edited.status == 200, edited.data
    record = api.get(f"/api/organizations/{organization}").json()
    assert (record["industry"], record["notes"], record["name"]) == ("Retail", "Keep", "Harbor & Pine")


def test_a_deal_is_edited_without_its_stage_and_moved_by_move_deal(api, make):
    organization = make.organization("Harbor & Pine")
    contact = make.contact("Sam Carter", organization_id=organization, status="lead")
    deal = make.deal("Renewal", stage="proposal", organization_id=organization, main_contact_id=contact)
    assert change(api, "update_deal", {"id": deal, "value": 777}).status == 200
    assert api.get(f"/api/deals/{deal}").json()["stage"] == "proposal"
    moved = change(api, "move_deal", {"id": deal, "stage": "won"})
    assert moved.status == 200, moved.data
    record = api.get(f"/api/deals/{deal}").json()
    assert (record["stage"], record["probability"], record["close_date"]) == ("won", 100, TODAY.isoformat())
    assert api.get(f"/api/contacts/{contact}").json()["status"] == "customer"


def test_an_activity_is_added_and_a_follow_up_ticked(api, make):
    deal = make.deal("Renewal")
    added = change(
        api,
        "add_activity",
        {"deal_id": deal, "description": "Call back", "type": "call", "follow_up_date": "2026-11-05"},
    )
    assert added.status == 201, added.data
    ticked = change(api, "update_activity", {"id": added.data["id"], "follow_up_done": True})
    assert ticked.status == 200, ticked.data
    entries = api.get(f"/api/deals/{deal}/timeline").json()["entries"]
    assert [e["follow_up_done"] for e in entries if e["id"] == added.data["id"]] == [True]


def test_a_route_refusing_a_change_gives_its_words(api, make):
    missing = change(api, "update_organization", {"id": 9999, "name": "Nobody"})
    assert missing.status == 404
    organization = make.organization("Harbor & Pine")
    bad = change(api, "update_contact", {"id": 1, "organization_id": organization, "email": "not an email"})
    assert bad.status in (404, 422)
    assert bad.words
