"""The insight cases are the ones in frontend/src/lib/costs.test.ts, because both sides have these rules."""
from app import months, summary

TODAY = "2026-06-15"


def service(i, name, **more):
    return {"id": i, "name": name, "active": 1, **more}


def bill(service_id, month, amount, added_at=None):
    return {"service_id": service_id, "month": month, "amount": amount, "added_at": added_at}


def monthly(service_id, start, count, amount=50):
    return [bill(service_id, months.add(start, i), amount) for i in range(count)]


def found(services, bills):
    return [n["id"] for n in summary.insights(services, bills, TODAY, "$")]


def test_quiet_when_all_is_well():
    assert found([service(1, "Gas")], monthly(1, "2025-01", 18)) == []


def test_a_quarterly_bill_is_not_late():
    quarterly = [bill(1, m, 100) for m in ("2025-01", "2025-04", "2025-07", "2026-01", "2026-04")]
    assert found([service(1, "Trash")], quarterly) == []
    [late] = summary.insights([service(1, "Trash")], quarterly[:-1], TODAY, "$")
    assert late["text"] == "Trash: April isn’t entered yet"


def test_a_jump_and_a_service_that_ended():
    water = [*monthly(1, "2025-01", 17), bill(1, "2026-06", 200)]
    assert found([service(1, "Water"), service(2, "Internet")], [*water, *monthly(2, "2025-01", 10)]) == [
        "1-up-2026-06", "2-ended-2025-10"]


def test_ignores_hidden_services():
    assert found([service(1, "Internet", active=0)], monthly(1, "2025-01", 5)) == []


def test_household():
    services = [service(1, "Gas"), service(2, "Water")]
    bills = [*monthly(1, "2025-01", 18), *monthly(2, "2025-01", 17, 1000), bill(1, "2026-07", 9, added_at=5)]
    result = summary.household({"currency": "$"}, services, bills, TODAY)
    # June still waits for water, and July was entered ahead
    assert result["stats"] == [{"label": "May", "value": "$1,050"}, {"label": "2026 so far", "value": "$5,250"}]
    assert result["recent"] == [{"at": 5, "text": "Gas for July: $9"}]
    assert summary.household({"currency": "$"}, services, [], TODAY) == {"stats": [], "notices": [], "recent": []}

    both = summary.combine([("Home", result), ("Cabin", result)])
    assert [s["label"] for s in both["stats"]] == ["Home, May", "Cabin, May"]
    assert both["notices"][0]["text"].startswith("Home: Water")
