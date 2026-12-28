import io
from datetime import date

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app import config, main, sheet, weather

client = TestClient(main.app)
TIERS = [{"up_to": 3000, "rate": 0}, {"up_to": None, "rate": 10}]


@pytest.fixture(autouse=True)
def clean():
    for table in ("bills", "usage", "readings", "daily", "plans", "notes"):
        main.db.execute(f"DELETE FROM {table}")
    main.db.execute("DELETE FROM households WHERE id > 1")


def service(kind):
    return next(s for s in client.get("/api/overview").json()["services"] if s["kind"] == kind)


def test_starts_with_the_usual_services():
    kinds = [s["kind"] for s in client.get("/api/overview").json()["services"]]
    assert kinds[:5] == ["electricity", "gas", "water", "trash", "internet"]


def test_bill_lifecycle():
    s = service("electricity")
    bill = {"service_id": s["id"], "month": "2026-01", "amount": 95.31, "usage": 812}
    bill_id = client.post("/api/bills", json=bill).json()["id"]
    assert client.post("/api/bills", json=bill).status_code == 409
    data = client.get("/api/overview").json()
    assert data["bills"][0]["amount"] == 95.31
    assert data["metered"][str(s["id"])]["usage"][0]["amount"] == 812
    client.put(f"/api/bills/{bill_id}", json={**bill, "month": "2026-02"})
    rows = client.get("/api/overview").json()["metered"][str(s["id"])]["usage"]
    assert [r["month"] for r in rows] == ["2026-02"]  # the usage moved along
    client.delete(f"/api/bills/{bill_id}")
    data = client.get("/api/overview").json()
    assert data["bills"] == [] and data["metered"][str(s["id"])]["usage"] == []


def test_usage_belongs_to_the_month_before_when_bills_come_late():
    s = service("water")
    client.put(f"/api/services/{s['id']}", json={**s, "lag": 1})
    client.post("/api/plans", json={"service_id": s["id"], "starts": "2025-01", "per": 1000,
                                    "fees": [{"name": "Base", "amount": 50}], "tiers": TIERS})
    client.post("/api/bills", json={"service_id": s["id"], "month": "2026-01", "amount": 70, "usage": 5000})
    client.post("/api/bills", json={"service_id": s["id"], "month": "2026-02", "amount": 90})
    rows = client.get("/api/overview").json()["metered"][str(s["id"])]["usage"]
    assert [(r["month"], r["amount"], r["estimated"], r["expected"]) for r in rows] == [
        ("2025-12", 5000, False, 70), ("2026-01", 7000, True, None),
    ]


def test_repeating_a_bill_fills_only_empty_months():
    s = service("internet")
    client.post("/api/bills", json={"service_id": s["id"], "month": "2024-11", "amount": 70})
    client.post("/api/bills", json={"service_id": s["id"], "month": "2025-01", "amount": 85})
    body = {"service_id": s["id"], "after": "2024-11", "through": "2025-02", "amount": 70}
    assert client.post("/api/bills/repeat", json=body).json() == {"added": 2}
    assert client.post("/api/bills/repeat", json=body).json() == {"added": 0}
    bills = {b["month"]: b["amount"] for b in client.get("/api/overview").json()["bills"]}
    assert bills == {"2024-11": 70, "2024-12": 70, "2025-01": 85, "2025-02": 70}
    next_year = date.today().year + 1
    ahead = {**body, "after": f"{next_year}-10", "through": f"{next_year}-12"}
    assert client.post("/api/bills/repeat", json=ahead).json() == {"added": 2}
    for through in (f"{next_year + 1}-01", "2025-13"):
        assert client.post("/api/bills/repeat", json={**body, "through": through}).status_code == 422
    assert client.post("/api/bills/repeat", json={**body, "after": "1990-01"}).status_code == 422


@pytest.mark.parametrize("change", [
    {"month": "2026-13"}, {"amount": "NaN"}, {"usage": -1}, {"service_id": 9999},
])
def test_bad_bills_are_refused(change):
    bill = {"service_id": service("gas")["id"], "month": "2026-01", "amount": 5, **change}
    assert client.post("/api/bills", json=bill).status_code in (404, 422)


def test_tiers_must_go_up():
    base = {"service_id": service("water")["id"], "starts": "2026-01", "per": 1000}
    for tiers in ([], [{"up_to": 5, "rate": 1}], [{"up_to": 5, "rate": 1}, {"up_to": 3, "rate": 1}, TIERS[1]]):
        assert client.post("/api/plans", json={**base, "tiers": tiers}).status_code == 422


def test_services_with_history_cant_be_deleted():
    s = service("trash")
    client.post("/api/bills", json={"service_id": s["id"], "month": "2026-01", "amount": 5})
    assert client.delete(f"/api/services/{s['id']}").status_code == 409


def test_overlapping_meter_exports_keep_the_fuller_day():
    s = service("water")
    for text in ("Date,Gallons\n2026-06-01,50\n2026-06-02,10\n", "Date,Gallons\n2026-06-02,80\n2026-06-03,5\n",
                 "Date,Gallons\n2026-06-01,20\n"):
        assert client.post("/api/meter", json={"service_id": s["id"], "text": text}).status_code == 200
    assert [d["amount"] for d in client.get("/api/overview").json()["daily"]] == [50, 80, 5]


def blank_pdf():
    out, w = io.BytesIO(), PdfWriter()
    w.add_blank_page(100, 100)
    w.write(out)
    return out.getvalue()


def test_attachments():
    s = service("trash")
    bill_id = client.post("/api/bills", json={"service_id": s["id"], "month": "2026-01", "amount": 5}).json()["id"]
    url = f"/api/bills/{bill_id}/file"
    assert client.put(url, content=b"<script>alert(1)</script>").status_code == 415
    assert client.put(url, content=blank_pdf()).status_code == 200
    assert client.get(url).headers["content-type"] == "application/pdf"
    client.delete(f"/api/bills/{bill_id}")
    assert not list(main.FILES.glob(f"{bill_id}.*"))


def test_scanning_pdfs_without_text_explains_itself():
    assert "photo" in client.post("/api/households/1/scan/pdf", content=blank_pdf()).json()["detail"]
    assert client.post("/api/households/1/scan/pdf", content=b"%PDF-broken").status_code == 422
    assert client.post("/api/households/1/scan/pdf", content=b"hello").status_code == 415


def test_password(monkeypatch):
    monkeypatch.setattr(main.auth, "password", "secret")
    locked = TestClient(main.app)
    assert locked.get("/api/overview").status_code == 200
    assert locked.put("/api/households/1", json={"name": "Mine"}).status_code == 401
    assert locked.get("/api/bills/1/file").status_code == 401
    monkeypatch.setattr(config, "PRIVATE", True)
    assert locked.get("/api/overview").status_code == 401
    assert locked.get("/api/health").status_code == 200
    locked.post("/api/auth/login", json={"password": "secret"})
    assert locked.get("/api/overview").status_code == 200


def test_households_are_kept_apart():
    s = service("water")
    bill_id = client.post("/api/bills", json={"service_id": s["id"], "month": "2026-01", "amount": 5}).json()["id"]
    client.put("/api/households/1/notes/2026-01", json={"text": "Ours"})
    other = client.post("/api/households", json={"name": "Cabin", "currency": "€"}).json()["id"]
    assert client.post("/api/households", json={"name": "cabin"}).status_code == 409
    theirs = client.get(f"/api/overview?household={other}").json()
    assert (theirs["household"]["name"], theirs["currency"]) == ("Cabin", "€")
    assert theirs["bills"] == [] and theirs["notes"] == {}
    water = next(x for x in theirs["services"] if x["kind"] == "water")
    assert water["id"] != s["id"]
    moved = {"service_id": water["id"], "month": "2026-01", "amount": 5}
    assert client.put(f"/api/bills/{bill_id}", json=moved).status_code == 409
    client.post("/api/bills", json=moved)
    client.put(f"/api/households/{other}/notes/2026-01", json={"text": "Theirs"})
    ours = client.get("/api/overview?household=1").json()
    assert [b["id"] for b in ours["bills"]] == [bill_id] and ours["notes"] == {"2026-01": "Ours"}


def test_deleting_a_household_takes_only_its_own_history():
    assert client.delete("/api/households/1").status_code == 409  # the only one
    ours = service("trash")
    client.post("/api/bills", json={"service_id": ours["id"], "month": "2026-01", "amount": 5})
    other = client.post("/api/households", json={"name": "Cabin"}).json()["id"]
    theirs = client.get(f"/api/overview?household={other}").json()["services"][0]
    bill = {"service_id": theirs["id"], "month": "2026-01", "amount": 5}
    bill_id = client.post("/api/bills", json=bill).json()["id"]
    client.put(f"/api/bills/{bill_id}/file", content=blank_pdf())
    assert client.delete(f"/api/households/{other}").status_code == 200
    assert not list(main.FILES.glob(f"{bill_id}.*"))
    assert len(main.db.query("SELECT * FROM bills")) == 1
    # a browser that still has it selected gets the first one
    assert client.get(f"/api/overview?household={other}").json()["household"]["id"] == 1


def test_importing_into_a_new_household(monkeypatch):
    tabs = [("2026", [["Month", "Water"], ["Jan", "$5.00"]])]
    monkeypatch.setattr(sheet, "fetch", lambda http, url: tabs)
    body = {"urls": ["x"], "new_household": "Cabin"}
    made = client.post("/api/sheets", json=body).json()
    data = client.get(f"/api/overview?household={made['household_id']}").json()
    assert [s["kind"] for s in data["services"]] == ["water"] and len(data["bills"]) == 1
    assert client.get(f"/api/households/{made['household_id']}/sheets").json() == {"urls": ["x"]}
    assert "sheets" not in data["household"]
    assert client.post("/api/sheets", json=body).status_code == 409
    assert client.post("/api/sheets", json={"urls": ["x"]}).status_code == 422
    tabs[:] = [("Sheet1", [["a"]])]
    assert client.post("/api/sheets", json={**body, "new_household": "Barn"}).status_code == 422
    assert [h["name"] for h in client.get("/api/households").json()] == ["Home", "Cabin"]


def test_weather_adds_up_rain_before_and_from_today():
    days = [f"2026-06-{d:02d}" for d in range(1, 11)]
    data = {"current": {"temperature_2m": 71.2, "weather_code": 3, "is_day": 1},
            "daily": {"time": days, "weather_code": [0] * 10, "temperature_2m_max": list(range(10)),
                      "temperature_2m_min": [0] * 10, "precipitation_sum": [0.1] * 6 + [None, 0.25, 0, 0.5]}}
    result = weather.summarise(data, "in")
    assert (result["wet_past"], result["wet_ahead"]) == (0.6, 0.75)
    assert [d["date"] for d in result["days"]] == days[7:]
