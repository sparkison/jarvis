import asyncio
import json
import logging
import sqlite3
import time
from datetime import date
from typing import Annotated, Literal

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints, model_validator

from . import config, cycles, kinds, meter, months, rates, scan, summary, weather
from . import sheet as sheets
from .auth import COOKIE, MAX_AGE, Auth
from .db import Database

logging.basicConfig(level=config.LOG_LEVEL, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)  # its request log would include the sheets' addresses
log = logging.getLogger("jarvis")

db = Database(config.DATA_DIR / "jarvis.db")
auth = Auth(db)
FILES = config.DATA_DIR / "bills"
ADMIN = [Depends(auth.require)]
# What a locked-out browser may still ask for when PRIVATE is on: logging in, and the health check
PUBLIC_API = {"/api/auth", "/api/auth/login", "/api/auth/logout", "/api/health"}
MAX_FILE = 20 * 1024 * 1024

if not db.get_setting("started"):
    with db.transaction():
        first = db.insert("households", {"name": "Home"})
        for starter in kinds.STARTERS:
            db.insert("services", {**kinds.new_service(starter), "household_id": first})
        db.set_setting("started", True)

app = FastAPI(title="Jarvis", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def private_mode(request: Request, call_next):
    """With PRIVATE on, no data leaves without the password. Page files hold no data, so they still load."""
    path = request.url.path
    if path == "/api/summary" and auth.is_manager(request):
        return await call_next(request)
    if config.PRIVATE and path.startswith("/api/") and path not in PUBLIC_API and not auth.authenticated(request):
        return JSONResponse({"detail": "This dashboard is locked."}, 401)
    return await call_next(request)


@app.exception_handler(sqlite3.IntegrityError)
async def conflict(request: Request, error: sqlite3.IntegrityError):
    log.warning("%s %s: %s", request.method, request.url.path, error)
    return JSONResponse({"detail": "There’s already an entry for that date."}, 409)


Month = Annotated[str, Field(pattern=r"^(19|20)\d\d-(0[1-9]|1[0-2])$")]
Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
Name = Annotated[Text, Field(min_length=1)]
Number = Annotated[float, Field(ge=0, le=1e9, allow_inf_nan=False)]
Money = Annotated[float, Field(ge=-1e6, le=1e6, allow_inf_nan=False)]


def found(table: str, row_id: int) -> dict:
    row = db.one(f"SELECT * FROM {table} WHERE id = ?", (row_id,))
    if not row:
        raise HTTPException(404, "That no longer exists")
    return row


# --- data ------------------------------------------------------------------------------
@app.get("/api/overview")
def overview(household: Annotated[int | None, Query()] = None):
    """Everything the app shows for a household, in one response: it's small, and the views all share it.

    Without one, or with one that has since been deleted, it's the first household.
    """
    today = date.today().isoformat()
    everyone = db.households()
    home = next((h for h in everyone if h["id"] == household), everyone[0])
    services = db.query("SELECT * FROM services WHERE household_id = ? ORDER BY id", (home["id"],))

    def mine(table: str, order: str) -> list[dict]:
        return db.query(f"SELECT * FROM {table} WHERE service_id IN "
                        f"(SELECT id FROM services WHERE household_id = ?) ORDER BY {order}", (home["id"],))

    bills, readings = mine("bills", "month, bills.id"), mine("readings", "date")
    daily, usage = mine("daily", "date"), mine("usage", "month")
    ids = {s["id"] for s in services}
    plans = [p for p in db.plans() if p["service_id"] in ids]

    def of(rows: list[dict], service: dict) -> list[dict]:
        return [r for r in rows if r["service_id"] == service["id"]]

    metered = {}
    for s in services:
        if s["unit"]:
            read = of(readings, s)
            metered[s["id"]] = {
                "usage": monthly_usage(s, of(usage, s), of(bills, s), of(plans, s)),
                "cycles": cycles.split(read),
                "current": cycles.current(read, of(daily, s), of(plans, s), today),
            }
    return {
        "today": today,
        "household": home,
        "currency": home["currency"],
        "services": [{**s, "utility": bool(s["utility"]), "active": bool(s["active"])} for s in services],
        "bills": bills,
        "plans": plans,
        "readings": [{**r, "cycle_start": bool(r["cycle_start"])} for r in readings],
        "daily": daily,
        "notes": {n["month"]: n["text"] for n in db.query("SELECT * FROM notes WHERE household_id = ?", (home["id"],))},
        "metered": metered,
    }


@app.get("/api/summary")
def manager_summary():
    """A few lines about every household, for dash-manager's page."""
    today, parts = date.today().isoformat(), []
    for home in db.households():
        services = db.query("SELECT * FROM services WHERE household_id = ? ORDER BY id", (home["id"],))
        bills = db.query("SELECT * FROM bills WHERE service_id IN (SELECT id FROM services WHERE household_id = ?)",
                         (home["id"],))
        parts.append((home["name"], summary.household(home, services, bills, today)))
    return summary.combine(parts)


def monthly_usage(service: dict, usage: list[dict], bills: list[dict], plans: list[dict]) -> list[dict]:
    """Usage per month next to its bill. Months without usage are worked out from the bill where that's certain."""
    used = {u["month"]: u["amount"] for u in usage}
    billed = {months.add(b["month"], -service["lag"]): b["amount"] for b in bills}
    rows = []
    for month in sorted(used.keys() | billed.keys()):
        plan, bill, amount = rates.in_effect(plans, month), billed.get(month), used.get(month)
        estimated = amount is None and plan is not None and bill is not None
        if estimated:
            amount = rates.usage_for(plan, bill)
        if amount is not None:
            rows.append({
                "month": month, "amount": amount, "estimated": estimated, "bill": bill,
                "expected": rates.cost(plan, amount) if plan and not estimated else None,
            })
    return rows


# --- households ------------------------------------------------------------------------
class Place(BaseModel):
    """A town, as found by /api/places."""
    name: Name
    region: Text = ""
    country_code: Annotated[Text, Field(max_length=2)] = ""
    latitude: Annotated[float, Field(ge=-90, le=90)]
    longitude: Annotated[float, Field(ge=-180, le=180)]


class HouseholdIn(BaseModel):
    name: Name
    description: Text = ""
    currency: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4)] = "$"
    place: Place | None = None

    def row(self) -> dict:
        return {**self.model_dump(), "place": self.place.model_dump_json() if self.place else None}


def check_name(name: str, household_id: int | None = None) -> None:
    """Two with one name couldn't be told apart in the switcher."""
    if any(h["name"].casefold() == name.casefold() and h["id"] != household_id for h in db.households()):
        raise HTTPException(409, f"There’s already a household called {name}")


@app.get("/api/households")
def list_households():
    return db.households()


@app.post("/api/households", dependencies=ADMIN)
def add_household(body: HouseholdIn):
    with db.transaction():
        check_name(body.name)
        household_id = db.insert("households", body.row())
        for starter in kinds.STARTERS:
            db.insert("services", {**kinds.new_service(starter), "household_id": household_id})
    return {"id": household_id}


@app.put("/api/households/{household_id}", dependencies=ADMIN)
def edit_household(household_id: int, body: HouseholdIn):
    found("households", household_id)
    check_name(body.name, household_id)
    db.update("households", household_id, body.row())
    return {"ok": True}


@app.delete("/api/households/{household_id}", dependencies=ADMIN)
def remove_household(household_id: int):
    """With all its history. The app asks for its name first."""
    found("households", household_id)
    with db.transaction():
        if len(db.households()) == 1:
            raise HTTPException(409, "This is the only household, so it can’t be deleted")
        files = db.query("SELECT file FROM bills JOIN services ON services.id = service_id "
                         "WHERE household_id = ? AND file IS NOT NULL", (household_id,))
        db.execute("DELETE FROM households WHERE id = ?", (household_id,))
    for f in files:
        (FILES / f["file"]).unlink(missing_ok=True)
    return {"ok": True}


@app.get("/api/places", dependencies=ADMIN)
def find_places(q: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]):
    try:
        return weather.search(q)
    except httpx.HTTPError as e:
        raise HTTPException(502, "Couldn’t reach the weather service. Try again in a minute.") from e


@app.get("/api/households/{household_id}/weather")
def household_weather(household_id: int):
    place = found("households", household_id)["place"]
    if not place:
        raise HTTPException(404, "No town is set for this household")
    try:
        return weather.forecast(json.loads(place))
    except httpx.HTTPError as e:
        raise HTTPException(502, "Couldn’t reach the weather service") from e


class NoteIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


@app.put("/api/households/{household_id}/notes/{month}", dependencies=ADMIN)
def save_note(household_id: int, month: Month, body: NoteIn):
    found("households", household_id)
    if body.text:
        db.execute("INSERT INTO notes VALUES (?, ?, ?) "
                   "ON CONFLICT(household_id, month) DO UPDATE SET text = excluded.text",
                   (household_id, month, body.text))
    else:
        db.execute("DELETE FROM notes WHERE household_id = ? AND month = ?", (household_id, month))
    return {"ok": True}


# --- services --------------------------------------------------------------------------
class ServiceIn(BaseModel):
    name: Name
    kind: Literal[tuple(kinds.KINDS)]
    provider: Text = ""
    unit: Annotated[Text, Field(max_length=12)] = ""
    lag: Annotated[int, Field(ge=0, le=3)] = 0
    utility: bool = True
    active: bool = True


@app.post("/api/households/{household_id}/services", dependencies=ADMIN)
def add_service(household_id: int, body: ServiceIn):
    found("households", household_id)
    return {"id": db.insert("services", {**body.model_dump(), "household_id": household_id})}


@app.put("/api/services/{service_id}", dependencies=ADMIN)
def edit_service(service_id: int, body: ServiceIn):
    before = found("services", service_id)
    if before["unit"] != body.unit and before["unit"]:
        for table in ("usage", "readings", "daily", "plans"):
            if db.one(f"SELECT 1 FROM {table} WHERE service_id = ?", (service_id,)):
                raise HTTPException(409, f"Usage is already recorded in {before['unit']}, so the unit can’t change.")
    db.update("services", service_id, body.model_dump())
    return {"ok": True}


@app.delete("/api/services/{service_id}", dependencies=ADMIN)
def remove_service(service_id: int):
    """Only an empty one: hiding is the way to retire a service without losing its history."""
    found("services", service_id)
    if any(db.one(f"SELECT 1 FROM {t} WHERE service_id = ?", (service_id,))
           for t in ("bills", "usage", "readings", "daily", "plans")):
        raise HTTPException(409, "This service has history. Hide it instead.")
    db.execute("DELETE FROM services WHERE id = ?", (service_id,))
    return {"ok": True}


# --- bills -----------------------------------------------------------------------------
class BillIn(BaseModel):
    service_id: int
    month: Month
    amount: Money
    usage: Number | None = None
    note: Annotated[Text, Field(max_length=500)] = ""
    source: Literal["manual", "scan"] = "manual"


def usage_month(service: dict, month: str) -> str:
    return months.add(month, -service["lag"])


def check_free(service: dict, month: str, bill_id: int | None = None) -> None:
    taken = db.one("SELECT id FROM bills WHERE service_id = ? AND month = ?", (service["id"], month))
    if taken and taken["id"] != bill_id:
        raise HTTPException(409, f"There’s already a {service['name']} bill for {month}. Edit that one instead.")


@app.post("/api/bills", dependencies=ADMIN)
def add_bill(body: BillIn):
    service = found("services", body.service_id)
    with db.transaction():
        check_free(service, body.month)
        bill_id = db.insert("bills", {**body.model_dump(exclude={"usage"}), "added_at": int(time.time())})
        if body.usage is not None and service["unit"]:
            db.set_usage(service["id"], usage_month(service, body.month), body.usage, body.source)
    return {"id": bill_id}


class RepeatIn(BaseModel):
    service_id: int
    after: Month
    through: Month
    amount: Money


@app.post("/api/bills/repeat", dependencies=ADMIN)
def repeat_bill(body: RepeatIn):
    """The same amount in every empty month after one, for bills that hardly change. Months with a bill keep theirs."""
    found("services", body.service_id)
    if body.through > f"{date.today().year + 1}-12":
        raise HTTPException(422, "Bills can be repeated through the end of next year")
    if body.through > months.add(body.after, 120):
        raise HTTPException(422, "That’s more than ten years of bills")
    added, month = 0, months.add(body.after, 1)
    with db.transaction():
        while month <= body.through:
            added += db.execute(
                "INSERT OR IGNORE INTO bills (service_id, month, amount, source) VALUES (?, ?, ?, 'manual')",
                (body.service_id, month, body.amount),
            )
            month = months.add(month, 1)
    return {"added": added}


@app.put("/api/bills/{bill_id}", dependencies=ADMIN)
def edit_bill(bill_id: int, body: BillIn):
    before, service = found("bills", bill_id), found("services", body.service_id)
    old_service = found("services", before["service_id"])
    if old_service["household_id"] != service["household_id"]:
        raise HTTPException(409, "That service belongs to another household")
    with db.transaction():
        check_free(service, body.month, bill_id)
        moved = (before["service_id"], before["month"]) != (body.service_id, body.month)
        if moved and old_service["unit"]:
            db.set_usage(old_service["id"], usage_month(old_service, before["month"]), None, "")
        db.update("bills", bill_id, body.model_dump(exclude={"usage"}))
        if service["unit"]:
            month = usage_month(service, body.month)
            row = db.one("SELECT amount FROM usage WHERE service_id = ? AND month = ?", (service["id"], month))
            if (row["amount"] if row else None) != body.usage:
                db.set_usage(service["id"], month, body.usage, "manual")
    return {"ok": True}


@app.delete("/api/bills/{bill_id}", dependencies=ADMIN)
def remove_bill(bill_id: int):
    bill = found("bills", bill_id)
    service = found("services", bill["service_id"])
    with db.transaction():
        db.execute("DELETE FROM bills WHERE id = ?", (bill_id,))
        db.set_usage(service["id"], usage_month(service, bill["month"]), None, "")
    if bill["file"]:
        (FILES / bill["file"]).unlink(missing_ok=True)
    return {"ok": True}


async def read_body(request: Request) -> bytes:
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_FILE:
            raise HTTPException(413, "That file is over 20 MB")
    return bytes(data)


def file_type(data: bytes) -> str | None:
    """By content, not by what the browser says it is."""
    if data.startswith(b"%PDF-"):
        return "pdf"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    return None


@app.put("/api/bills/{bill_id}/file", dependencies=ADMIN)
async def attach_file(bill_id: int, request: Request):
    bill = found("bills", bill_id)
    data = await read_body(request)
    kind = file_type(data)
    if not kind:
        raise HTTPException(415, "Attach a PDF, JPEG or PNG")
    FILES.mkdir(parents=True, exist_ok=True)
    name = f"{bill_id}.{kind}"
    (FILES / name).write_bytes(data)
    if bill["file"] and bill["file"] != name:
        (FILES / bill["file"]).unlink(missing_ok=True)
    db.update("bills", bill_id, {"file": name})
    return {"ok": True}


@app.get("/api/bills/{bill_id}/file", dependencies=ADMIN)
def bill_file(bill_id: int):
    """Behind the password even when viewing is open: a bill has an address and an account number on it."""
    name = found("bills", bill_id)["file"]
    if not name or not (FILES / name).is_file():
        raise HTTPException(404, "No file is attached to that bill")
    return FileResponse(FILES / name, content_disposition_type="inline", filename=f"bill-{name}",
                        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"})


# --- scanning --------------------------------------------------------------------------
class ScanIn(BaseModel):
    text: Annotated[str, Field(max_length=200_000)]


def draft(household_id: int, text: str, written: str = "") -> dict:
    return scan.parse(text, db.query("SELECT * FROM services WHERE household_id = ? AND active = 1 ORDER BY id",
                                     (household_id,)), written)


@app.post("/api/households/{household_id}/scan/text", dependencies=ADMIN)
def scan_text(household_id: int, body: ScanIn):
    """Text the browser read from a photo."""
    return draft(household_id, body.text)


@app.post("/api/households/{household_id}/scan/pdf", dependencies=ADMIN)
async def scan_pdf(household_id: int, request: Request):
    data = await read_body(request)
    if file_type(data) != "pdf":
        raise HTTPException(415, "That isn’t a PDF")
    try:
        return await asyncio.to_thread(lambda: draft(household_id, *scan.pdf_text(data)))
    except scan.ScanError as e:
        raise HTTPException(422, str(e)) from e


# --- rates -----------------------------------------------------------------------------
class Fee(BaseModel):
    name: Name
    amount: Money


class Tier(BaseModel):
    up_to: Annotated[float, Field(gt=0, le=1e9)] | None
    rate: Number


class PlanIn(BaseModel):
    service_id: int
    name: Text = ""
    starts: Month
    per: Annotated[float, Field(gt=0, le=1e6)] = 1
    fees: Annotated[list[Fee], Field(max_length=30)] = []
    tiers: Annotated[list[Tier], Field(min_length=1, max_length=12)]

    @model_validator(mode="after")
    def tiers_in_order(self):
        limits = [t.up_to for t in self.tiers]
        if limits[-1] is not None or None in limits[:-1] or limits[:-1] != sorted(set(limits[:-1])):
            raise ValueError("Tiers must go up, and only the last has no limit")
        return self

    def row(self) -> dict:
        data = self.model_dump()
        return {**data, "fees": json.dumps(data["fees"]), "tiers": json.dumps(data["tiers"]), "source": "manual"}


@app.post("/api/plans", dependencies=ADMIN)
def add_plan(body: PlanIn):
    found("services", body.service_id)
    return {"id": db.insert("plans", body.row())}


@app.put("/api/plans/{plan_id}", dependencies=ADMIN)
def edit_plan(plan_id: int, body: PlanIn):
    found("plans", plan_id)
    db.update("plans", plan_id, body.row())
    return {"ok": True}


@app.delete("/api/plans/{plan_id}", dependencies=ADMIN)
def remove_plan(plan_id: int):
    found("plans", plan_id)
    db.execute("DELETE FROM plans WHERE id = ?", (plan_id,))
    return {"ok": True}


# --- the meter -------------------------------------------------------------------------
class ReadingIn(BaseModel):
    service_id: int
    date: date
    value: Number
    cycle_start: bool = False


@app.post("/api/readings", dependencies=ADMIN)
def add_reading(body: ReadingIn):
    """One per day: a second one replaces the first."""
    found("services", body.service_id)
    db.execute(
        "INSERT INTO readings (service_id, date, value, cycle_start, source) VALUES (?, ?, ?, ?, 'manual') "
        "ON CONFLICT(service_id, date) DO UPDATE SET value = excluded.value, cycle_start = excluded.cycle_start, "
        "source = 'manual'",
        (body.service_id, body.date.isoformat(), body.value, body.cycle_start),
    )
    return {"ok": True}


@app.delete("/api/readings/{reading_id}", dependencies=ADMIN)
def remove_reading(reading_id: int):
    found("readings", reading_id)
    db.execute("DELETE FROM readings WHERE id = ?", (reading_id,))
    return {"ok": True}


class MeterIn(BaseModel):
    service_id: int
    text: Annotated[str, Field(max_length=30_000_000)]


@app.post("/api/meter", dependencies=ADMIN)
def import_meter(body: MeterIn):
    service = found("services", body.service_id)
    try:
        result = meter.parse(body.text, service["unit"])
    except meter.MeterError as e:
        raise HTTPException(422, str(e)) from e
    with db.transaction():
        for day, amount in result["days"].items():
            # exports overlap, and the first and last day are often cut short: the fuller one is right
            db.execute(
                "INSERT INTO daily (service_id, date, amount) VALUES (?, ?, ?) ON CONFLICT(service_id, date) "
                "DO UPDATE SET amount = max(daily.amount, excluded.amount)", (service["id"], day, amount),
            )
    return {"days": len(result["days"]), "total": sum(result["days"].values()), "column": result["column"]}


@app.delete("/api/meter", dependencies=ADMIN)
def clear_meter(service_id: Annotated[int, Query()]):
    return {"days": db.execute("DELETE FROM daily WHERE service_id = ?", (service_id,))}


# --- importing sheets ------------------------------------------------------------------
class SheetsIn(BaseModel):
    urls: Annotated[list[Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]],
                    Field(min_length=1, max_length=5)]
    # which household it's for: an existing one, or the name of a new one
    household_id: int | None = None
    new_household: Name | None = None

    @model_validator(mode="after")
    def one_household(self):
        if (self.household_id is None) == (self.new_household is None):
            raise ValueError("Choose a household, or name a new one")
        return self


@app.get("/api/households/{household_id}/sheets", dependencies=ADMIN)
def get_sheets(household_id: int):
    return {"urls": json.loads(found("households", household_id)["sheets"])}


@app.post("/api/sheets", dependencies=ADMIN)
def import_sheets(body: SheetsIn):
    if body.new_household:
        check_name(body.new_household)
    else:
        found("households", body.household_id)
    try:
        tabs = []
        with httpx.Client(timeout=30, follow_redirects=True) as client:
            for url in body.urls:
                tabs += sheets.fetch(client, url)
        with db.transaction():  # so a sheet that can't be used doesn't leave an empty household behind
            household_id = body.household_id or db.insert("households", {"name": body.new_household})
            result = sheets.save(db, household_id, tabs)  # together, because the bills confirm the water rates
            db.update("households", household_id, {"sheets": json.dumps(body.urls)})
    except sheets.SheetError as e:
        raise HTTPException(422, str(e)) from e
    return {**result, "household_id": household_id}


# --- admin lock ------------------------------------------------------------------------
class PasswordIn(BaseModel):
    password: str


@app.get("/api/auth")
def auth_status(request: Request):
    return {"required": auth.required, "authenticated": auth.authenticated(request), "private": config.PRIVATE}


@app.post("/api/auth/login")
async def auth_login(body: PasswordIn, response: Response):
    if not auth.required:
        return {"required": False, "authenticated": True, "private": False}
    if not auth.check_password(body.password):
        await asyncio.sleep(1)  # slow down guessing
        raise HTTPException(401, "Wrong password")
    response.set_cookie(COOKIE, auth.make_token(), max_age=MAX_AGE, httponly=True, samesite="strict")
    return {"required": True, "authenticated": True, "private": config.PRIVATE}


@app.post("/api/auth/logout")
def auth_logout(response: Response):
    response.delete_cookie(COOKIE)
    return {"required": auth.required, "authenticated": not auth.required, "private": config.PRIVATE}


@app.get("/api/health")
def health():
    return {"ok": True}


# --- frontend --------------------------------------------------------------------------
if config.STATIC_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=config.STATIC_DIR / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404)
        root = config.STATIC_DIR.resolve()
        file = (root / path).resolve()
        if path and file.is_file() and root in file.parents:
            return FileResponse(file)
        return FileResponse(config.STATIC_DIR / "index.html")
else:
    log.info("No frontend build at %s; serving API only", config.STATIC_DIR)
