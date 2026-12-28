import csv
import io

import pytest

from app import sheet
from app.db import Database


def rows(text):
    return list(csv.reader(io.StringIO(text.strip())))


YEAR = rows("""
Month,Xcel,kWH,Black Hills,Water,Gal. (1k),Pool,Total,Notes
Jan,$150.00,1173,60,$100.00,3,,310,Lights
Feb,$140.00,,55,$100.00,4,20,315,
Mar,,,,$112.90,8,,,
Apr,,,,$168.36,,,,
Total,290,1173,115,481,15,20,,
,,,,,,,,
Home Expense,Home Depot,,,,,,,
""")


def cycle(start, end, first, last, rate="12.9"):
    return rows(f"""
Date,Current Reading,Month to date (*1k),Avg. Gal/Day,Fees,Price,Projected Cost
{start},{first},{last - first},1,Water Base,$70.00,$70.00
{end},{last},,,"T1: First 3,000 Gallons",0,0
,,,,"T2: 3,001 - 7,000",{rate},0
,,,,"T3: 7,001 - 20,000",16.76,0
,,,,"T4: Over 20,000",23.86,0
,,,,,Total,70
,,,,,Sewer,30
,,,,,Projected Total,100
,,,,,Actual,
""")


def test_a_year_of_bills():
    y = sheet.parse_year("2026", YEAR)
    assert {(b["column"], b["month"], b["amount"]) for b in y["bills"]} >= {
        ("Xcel", "2026-01", 150.0), ("Pool", "2026-02", 20.0), ("Water", "2026-03", 112.9),
    }
    assert not [b for b in y["bills"] if b["column"] in ("Total", "Home Depot")]
    assert {"column": "Water", "month": "2026-01", "amount": 3000} in y["usage"]
    assert {"column": "Xcel", "month": "2026-01", "amount": 1173} in y["usage"]
    assert y["notes"] == {"2026-01": "Lights"}


def test_a_water_cycle():
    c = sheet.parse_cycle("Mar 2026", cycle("3/1/2026", "3/30/0202", 100, 108))
    assert [(r["date"], r["value"]) for r in c["readings"]] == [("2026-03-01", 100000), ("2026-03-30", 108000)]
    assert c["used"] == 8000
    assert c["plan"]["fees"] == [{"name": "Water Base", "amount": 70}, {"name": "Sewer", "amount": 30}]
    assert [t["up_to"] for t in c["plan"]["tiers"]] == [3000, 7000, 20000, None]


def test_older_tier_wording():
    text = """
Date,Current Reading,,,Fees,Price,Projected Cost
1/1/2020,1,,,Service line fee,18.86,18.86
,,,,"First 15,000 Gallons",3.65,0
,,,,"Over 15,000 Gallons",3.93,0
,,,,"Over 30,000 Gallons",4.94,0
"""
    tiers = sheet.parse_cycle("January 2020", rows(text))["plan"]["tiers"]
    assert tiers == [{"up_to": 15000, "rate": 3.65}, {"up_to": 30000, "rate": 3.93}, {"up_to": None, "rate": 4.94}]


@pytest.fixture
def db(tmp_path):
    db = Database(tmp_path / "test.db")
    db.insert("households", {"name": "Home"})
    return db


TABS = [
    ("2026", YEAR),
    ("Feb 2026", cycle("2/1/2026", "3/1/2026", 96, 100)),
    ("Mar 2026", cycle("3/1/2026", "3/30/2026", 100, 108)),
]


def test_bills_confirm_rates_and_how_late_the_bill_comes(db):
    sheet.save(db, 1, TABS)
    water = db.one("SELECT * FROM services WHERE kind = 'water'")
    assert water["lag"] == 1
    plans = db.plans(water["id"])
    assert [p["starts"] for p in plans] == ["2026-01"]  # January has no tab, but its bill fits the same rates


def test_rates_that_contradict_the_bills_are_left_out(db):
    wrong = ("Feb 2026", cycle("2/1/2026", "3/1/2026", 96, 100, rate="99"))
    sheet.save(db, 1, [TABS[0], wrong, TABS[2]])
    assert all(t["rate"] != 99 for p in db.plans() for t in p["tiers"])


def test_importing_again_keeps_changes_made_here(db):
    sheet.save(db, 1, TABS)
    count = len(db.query("SELECT * FROM bills"))
    db.execute("UPDATE bills SET amount = 1, source = 'manual' WHERE month = '2026-01'")
    sheet.save(db, 1, TABS)
    assert {b["amount"] for b in db.query("SELECT * FROM bills WHERE month = '2026-01'")} == {1}
    assert len(db.query("SELECT * FROM bills")) == count


def test_importing_again_only_adds_what_is_missing(db):
    first = sheet.save(db, 1, TABS)
    assert first["kept"] == []
    tables = ("bills", "usage", "readings", "plans", "services")
    before = {t: db.query(f"SELECT * FROM {t} ORDER BY 1, 2") for t in tables}
    again = sheet.save(db, 1, TABS)
    assert again == {"bills": 0, "usage": 0, "readings": 0, "plans": 0, "kept": []}
    changed = [("2026", [[c.replace("$150.00", "$155.00") for c in r] for r in YEAR])]  # and the cycle tabs are gone
    result = sheet.save(db, 1, changed)
    assert [(k["month"], k["amount"], k["sheet"]) for k in result["kept"]] == [("2026-01", 150, 155)]
    for table, rows_before in before.items():
        assert db.query(f"SELECT * FROM {table} ORDER BY 1, 2") == rows_before


def test_the_next_tab_closes_the_cycle_before_it(db):
    sheet.save(db, 1, TABS[:2])
    result = sheet.save(db, 1, TABS)
    assert (result["readings"], result["plans"]) == (1, 0)
    assert [r["cycle_start"] for r in db.query("SELECT * FROM readings ORDER BY date")] == [1, 1, 0]


def test_a_delay_set_by_hand_survives_an_import(db):
    sheet.save(db, 1, TABS)
    db.execute("UPDATE services SET lag = 0 WHERE kind = 'water'")
    sheet.save(db, 1, TABS)
    assert db.one("SELECT lag FROM services WHERE kind = 'water'")["lag"] == 0


def test_unrelated_sheet(db):
    with pytest.raises(sheet.SheetError):
        sheet.save(db, 1, [("Sheet1", [["a", "b"]])])


def test_each_household_gets_its_own_copy(db):
    sheet.save(db, 1, TABS)
    other = db.insert("households", {"name": "Cabin"})
    first = db.query("SELECT * FROM bills")
    result = sheet.save(db, other, TABS)
    assert result["bills"] == len(first) and result["kept"] == []
    assert db.query("SELECT * FROM bills WHERE id <= ?", (len(first),)) == first
    assert [n["household_id"] for n in db.query("SELECT * FROM notes")] == [1, other]
    names = [db.query("SELECT name, provider, lag FROM services WHERE household_id = ? ORDER BY id", (h,))
             for h in (1, other)]
    assert names[0] == names[1]
