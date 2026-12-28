import asyncio
import json
import logging
import sqlite3
from datetime import date
from typing import Annotated, Literal

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints, model_validator

from . import config, cycles, kinds, meter, months, rates, scan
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
        for starter in kinds.STARTERS:
            db.insert("services", kinds.new_service(starter))
        db.set_setting("started", True)

app = FastAPI(title="Jarvis", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def private_mode(request: Request, call_next):
    """With PRIVATE on, no data leaves without the password. Page files hold no data, so they still load."""
    path = request.url.path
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
def overview():
    """Everything the app shows, in one response: it's small, and the views all share it."""
    today = date.today().isoformat()
    services = db.query("SELECT * FROM services ORDER BY id")
    bills = db.query("SELECT * FROM bills ORDER BY month")
    plans = db.plans()
    readings = db.query("SELECT * FROM readings ORDER BY date")
    daily = db.query("SELECT * FROM daily ORDER BY date")
    usage = db.query("SELECT * FROM usage ORDER BY month")

    def of(rows: list[dict], service: dict) -> list[dict]:
        return [r for r in rows if r["service_id"] == service["id"]]

    metered = {}
    for s in services:
        if s["unit"]:
            mine = of(readings, s)
            metered[s["id"]] = {
                "usage": monthly_usage(s, of(usage, s), of(bills, s), of(plans, s)),
                "cycles": cycles.split(mine),
                "current": cycles.current(mine, of(daily, s), of(plans, s), today),
            }
    return {
        "today": today,
        "currency": db.get_setting("currency", "$"),
        "services": [{**s, "utility": bool(s["utility"]), "active": bool(s["active"])} for s in services],
        "bills": bills,
        "plans": plans,
        "readings": [{**r, "cycle_start": bool(r["cycle_start"])} for r in readings],
        "daily": daily,
        "notes": {n["month"]: n["text"] for n in db.query("SELECT * FROM notes")},
        "metered": metered,
    }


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


class SettingsIn(BaseModel):
    currency: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4)]


@app.put("/api/settings", dependencies=ADMIN)
def save_settings(body: SettingsIn):
    db.set_setting("currency", body.currency)
    return {"ok": True}


class NoteIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


@app.put("/api/notes/{month}", dependencies=ADMIN)
def save_note(month: Month, body: NoteIn):
    if body.text:
        db.execute("INSERT INTO notes VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET text = excluded.text",
                   (month, body.text))
    else:
        db.execute("DELETE FROM notes WHERE month = ?", (month,))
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


@app.post("/api/services", dependencies=ADMIN)
def add_service(body: ServiceIn):
    return {"id": db.insert("services", body.model_dump())}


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
        bill_id = db.insert("bills", body.model_dump(exclude={"usage"}))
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


def draft(text: str) -> dict:
    return scan.parse(text, db.query("SELECT * FROM services WHERE active = 1 ORDER BY id"))


@app.post("/api/scan/text", dependencies=ADMIN)
def scan_text(body: ScanIn):
    """Text the browser read from a photo."""
    return draft(body.text)


@app.post("/api/scan/pdf", dependencies=ADMIN)
async def scan_pdf(request: Request):
    data = await read_body(request)
    if file_type(data) != "pdf":
        raise HTTPException(415, "That isn’t a PDF")
    try:
        return await asyncio.to_thread(lambda: draft(scan.pdf_text(data)))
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


@app.get("/api/sheets", dependencies=ADMIN)
def get_sheets():
    return {"urls": db.get_setting("sheets", [])}


@app.post("/api/sheets", dependencies=ADMIN)
def import_sheets(body: SheetsIn):
    try:
        tabs = []
        with httpx.Client(timeout=30, follow_redirects=True) as client:
            for url in body.urls:
                tabs += sheets.fetch(client, url)
        result = sheets.save(db, tabs)  # together, because the bills confirm the water rates
    except sheets.SheetError as e:
        raise HTTPException(422, str(e)) from e
    db.set_setting("sheets", body.urls)
    return result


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
