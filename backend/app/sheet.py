"""Imports bills, usage, meter readings and rates from link-shared Google Sheets.

Tabs are recognised by their headers:
- a year of bills: titled with the year, a "Month" column, then one column per service
- a water cycle: titled with the month, "Date" and "Current Reading" columns, with the rates listed beside them
"""
import csv
import io
import json
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

import httpx

from . import kinds, months, rates
from .db import Database

BASE = "https://docs.google.com/spreadsheets/d"
SHEET_ID = re.compile(r"/spreadsheets/d/([A-Za-z0-9_-]{20,})")
TAB = re.compile(r'items\.push\(\{name: "((?:[^"\\]|\\.)*)".*?gid: "(\d+)"', re.S)
USAGE_COLUMN = re.compile(r"^(kwh|therms?|ccf|gal)\b", re.I)
SKIP_COLUMNS = {"", "month", "total", "notes"}


class SheetError(Exception):
    pass


def sheet_id(url: str) -> str | None:
    m = SHEET_ID.search(url)
    return m[1] if m else None


def fetch(client: httpx.Client, url: str) -> list[tuple[str, list[list[str]]]]:
    """Every tab, as (title, rows)."""
    sid = sheet_id(url)
    if not sid:
        raise SheetError("That doesn't look like a Google Sheets link")
    try:
        page = client.get(f"{BASE}/{sid}/htmlview")
        if page.status_code != 200 or "accounts.google.com" in str(page.url):
            raise SheetError("Couldn't open the sheet. Is it shared as “anyone with the link can view”?")
        tabs = TAB.findall(page.text)
        if not tabs:
            raise SheetError("Couldn't find any tabs in the sheet")

        def rows(tab: tuple[str, str]) -> tuple[str, list[list[str]]]:
            res = client.get(f"{BASE}/{sid}/export", params={"format": "csv", "gid": tab[1]})
            if res.status_code != 200 or "text/csv" not in res.headers.get("content-type", ""):
                raise SheetError(f"Couldn't read the “{tab[0]}” tab. Try again in a minute.")
            return tab[0], list(csv.reader(io.StringIO(res.content.decode("utf-8"))))

        with ThreadPoolExecutor(6) as pool:
            return list(pool.map(rows, tabs))
    except httpx.HTTPError as e:
        raise SheetError("Couldn't reach Google Sheets. Try again in a minute.") from e


def money(text: str) -> float | None:
    cleaned = re.sub(r"[^\d.\-]", "", text)
    try:
        return round(float(cleaned), 4)
    except ValueError:
        return None


# --- a year of bills -------------------------------------------------------------------
def parse_year(title: str, rows: list[list[str]]) -> dict | None:
    if not re.fullmatch(r"\s*(19|20)\d\d\s*", title) or not rows or rows[0][:1] != ["Month"]:
        return None
    year, header = title.strip(), [c.strip() for c in rows[0]]
    bills, usage, notes = [], [], {}
    for row in rows[1:]:
        n = months.number(row[0]) if row and row[0].strip() else None
        if not n:
            break  # the totals, and whatever is kept below them
        month, column = f"{year}-{n:02d}", ""
        for name, cell in zip(header, row, strict=False):
            if name.lower() == "notes" and cell.strip():
                notes[month] = cell.strip()
            value = money(cell)
            if USAGE_COLUMN.match(name):
                if value is not None and column:
                    scale = 1000 if "1k" in name.lower() else 1
                    usage.append({"column": column, "month": month, "amount": value * scale})
            elif name.lower() not in SKIP_COLUMNS:
                column = name
                if value is not None:
                    bills.append({"column": name, "month": month, "amount": value})
    return {"bills": bills, "usage": usage, "notes": notes}


# --- a water cycle ---------------------------------------------------------------------
def parse_date(text: str, year: str) -> str | None:
    """The sheet's dates, repairing a mistyped year ("6/24/0202") from the tab's title."""
    text = text.strip()
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y"):
        try:
            d = datetime.strptime(text, fmt).date()  # noqa: DTZ007
        except ValueError:
            continue
        return (d if d.year > 1990 else date(int(year), d.month, d.day)).isoformat()
    return None


def parse_cycle(title: str, rows: list[list[str]]) -> dict | None:
    month = months.from_title(title)
    if not month or not rows or [c.strip() for c in rows[0][:2]] != ["Date", "Current Reading"]:
        return None
    readings, fees, tiers = [], [], []
    for row in rows[1:]:
        cells = [c.strip() for c in row] + [""] * 7
        when, value = parse_date(cells[0], month[:4]), money(cells[1])
        if when and value is not None:
            readings.append({"date": when, "value": value * 1000})
        label, price, cost = cells[4], money(cells[5]), money(cells[6])
        if re.match(r"(T\d: )?(First|Over|[\d,]+ - )", label) and price is not None:
            low = re.search(r"Over ([\d,]+)", label)
            high = re.search(r"First ([\d,]+)|- ([\d,]+)", label)
            tiers.append({
                "low": int(low[1].replace(",", "")) if low else None,
                "up_to": int((high[1] or high[2]).replace(",", "")) if high else None, "rate": price,
            })
        elif label and price is not None:
            fees.append({"name": label, "amount": price})
        elif cells[5] and not re.search("total|actual", cells[5], re.I) and cost is not None:
            fees.append({"name": cells[5], "amount": cost})  # listed under the total: sewer, storm drainage
    for tier, following in zip(tiers, tiers[1:], strict=False):
        tier["up_to"] = tier["up_to"] or following["low"]  # "Over 15,000" ends where "Over 30,000" starts
    plan = {"per": 1000, "fees": fees, "tiers": [{"up_to": t["up_to"], "rate": t["rate"]} for t in tiers]}
    used = readings[-1]["value"] - readings[0]["value"] if len(readings) > 1 else None
    return {"month": month, "readings": readings, "plan": plan if tiers else None, "used": used}


def match_plans(cycles: list[dict], bills: dict[str, float], usage: dict[str, float]) -> tuple[list[dict], int | None]:
    """The rate plans that explain the bills, and how many months after the usage the bill comes.

    A tab's prices may be a copy nobody updated, so only those that give a real bill to the cent count, plus the
    newest tab's. Each plan starts at the first month it explains, which can be before its own tab.
    """
    used = {c["month"]: round(c["used"], -3) for c in cycles if c["used"]} | usage

    def explains(plan: dict, month: str, lag: int) -> bool:
        bill = bills.get(months.add(month, lag))
        return bill is not None and month in used and abs(rates.cost(plan, used[month]) - bill) <= 0.02

    with_plan = sorted((c for c in cycles if c["plan"]), key=lambda c: c["month"])
    if not with_plan:
        return [], None
    hits = Counter(lag for lag in (0, 1, 2) for c in with_plan if explains(c["plan"], c["month"], lag))
    lag = hits.most_common(1)[0][0] if hits else None
    if lag is None:
        kept = with_plan
    else:
        kept = [c for c in with_plan if explains(c["plan"], c["month"], lag) or c is with_plan[-1]]
    result: list[dict] = []
    for c in kept:
        if result and result[-1]["fees"] == c["plan"]["fees"] and result[-1]["tiers"] == c["plan"]["tiers"]:
            continue
        starts = c["month"]
        if lag is not None:
            while explains(c["plan"], months.add(starts, -1), lag) and (
                not result or months.add(starts, -1) > result[-1]["starts"]
            ):
                starts = months.add(starts, -1)
        result.append({**c["plan"], "starts": starts, "name": ""})
    return result, lag


# --- saving ----------------------------------------------------------------------------
def save(db: Database, household: int, tabs: list[tuple[str, list[list[str]]]]) -> dict:
    """Adds what's missing here. Where both have a value Jarvis keeps its own, and says where the sheet differs."""
    years = {t: y for t, rows in tabs if (y := parse_year(t, rows))}
    cycles = sorted((c for t, rows in tabs if (c := parse_cycle(t, rows))), key=lambda c: c["month"])
    if not years and not cycles:
        raise SheetError("No tabs Jarvis understands: expected yearly tabs of bills or monthly tabs of meter readings")
    with db.transaction():
        return {**_save_years(db, household, years), **_save_cycles(db, household, cycles)}


def _add(db: Database, table: str, service: int, month: str, amount: float) -> bool:
    return bool(db.execute(
        f"INSERT OR IGNORE INTO {table} (service_id, month, amount, source) VALUES (?, ?, ?, 'sheet')",
        (service, month, amount),
    ))


def _save_years(db: Database, household: int, years: dict[str, dict]) -> dict:
    ids: dict[str, int] = {}
    for title in sorted(years, reverse=True):  # the newest tab names the provider
        for row in years[title]["bills"] + years[title]["usage"]:
            if row["column"] not in ids:
                ids[row["column"]] = _service_for(db, household, row["column"])
    count = {"bills": 0, "usage": 0}
    kept = []
    for year in years.values():
        for row in year["bills"]:
            service = ids[row["column"]]
            if _add(db, "bills", service, row["month"], row["amount"]):
                count["bills"] += 1
                continue
            here = db.one("SELECT amount FROM bills WHERE service_id = ? AND month = ?", (service, row["month"]))
            if abs(here["amount"] - row["amount"]) >= 0.005:
                kept.append({"service": row["column"], "month": row["month"],
                             "amount": here["amount"], "sheet": row["amount"]})
        for row in year["usage"]:
            count["usage"] += _add(db, "usage", ids[row["column"]], row["month"], row["amount"])
        for month, text in year["notes"].items():
            db.execute("INSERT OR IGNORE INTO notes VALUES (?, ?, ?)", (household, month, text))
    return {**count, "kept": sorted(kept, key=lambda k: k["month"], reverse=True)}


def _service_for(db: Database, household: int, column: str) -> int:
    kind = kinds.guess(column)

    def add(**details: str) -> int:
        return db.insert("services", {**kinds.new_service(kind, **details), "household_id": household})

    if kind == "other":
        found = db.one("SELECT * FROM services WHERE household_id = ? AND name = ? COLLATE NOCASE", (household, column))
        return found["id"] if found else add(name=column)
    # a column titled with what it is ("Water") rather than who bills it says nothing about the provider
    provider = "" if column.lower() == kinds.KINDS[kind][0].lower() else column
    found = db.one("SELECT * FROM services WHERE household_id = ? AND kind = ? ORDER BY active DESC, id",
                   (household, kind))
    if not found:
        return add(provider=provider)
    if provider and not found["provider"]:
        db.update("services", found["id"], {"provider": provider})
    return found["id"]


def _save_cycles(db: Database, household: int, cycles: list[dict]) -> dict:
    if not cycles:
        return {"readings": 0, "plans": 0}
    service = _service_for(db, household, "Water")
    count = 0
    for i, cycle in enumerate(cycles):
        for n, r in enumerate(cycle["readings"]):
            # every tab opens on a billing reading, and all but the newest end on one
            opens = n == 0
            starts = int(opens or (n == len(cycle["readings"]) - 1 and i < len(cycles) - 1))
            added = db.execute(
                "INSERT OR IGNORE INTO readings (service_id, date, value, cycle_start, source) "
                "VALUES (?, ?, ?, ?, 'sheet')", (service, r["date"], r["value"], starts),
            )
            count += added
            if starts and not added:  # the last reading of what was the newest tab turns out to end its cycle
                db.execute("UPDATE readings SET cycle_start = 1 WHERE service_id = ? AND date = ? AND source = 'sheet'",
                           (service, r["date"]))
    bills = {r["month"]: r["amount"]
             for r in db.query("SELECT month, amount FROM bills WHERE service_id = ?", (service,))}
    usage = {r["month"]: r["amount"]
             for r in db.query("SELECT month, amount FROM usage WHERE service_id = ?", (service,))}
    plans, lag = match_plans(cycles, bills, usage)
    existing = db.plans(service)
    if lag is not None:
        if not existing:  # the first import works the delay out; after that it's a setting
            db.update("services", service, {"lag": lag})
        # months from before the bills sheet had usage, where the bill proves the readings covered the whole cycle
        for c in cycles:
            plan = rates.in_effect(plans, c["month"])
            bill = bills.get(months.add(c["month"], lag))
            if c["used"] and plan and bill and abs(rates.cost(plan, round(c["used"], -3)) - bill) <= 0.02:
                db.execute("INSERT OR IGNORE INTO usage VALUES (?, ?, ?, 'sheet')",
                           (service, c["month"], round(c["used"], -3)))

    def known(plan: dict) -> bool:
        here = rates.in_effect(existing, plan["starts"])
        return here is not None and all(here[k] == plan[k] for k in ("per", "fees", "tiers"))

    saved = sum(
        db.execute(
            "INSERT OR IGNORE INTO plans (service_id, name, starts, per, fees, tiers, source) "
            "VALUES (?, ?, ?, ?, ?, ?, 'sheet')",
            (service, p["name"], p["starts"], p["per"], json.dumps(p["fees"]), json.dumps(p["tiers"])),
        )
        for p in plans if not known(p)
    )
    return {"readings": count, "plans": saved}
