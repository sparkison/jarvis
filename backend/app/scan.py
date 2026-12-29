"""Reads a bill's text: what it cost, for which month, and how much was used.

Runs entirely here; nothing is sent anywhere. Bills all look different, so this is a first draft for the person to
check, never something to save unseen. Photos are turned into text in the browser and arrive as text.
"""
import io
import re
from datetime import date, datetime

import pypdf

from . import kinds

MAX_PAGES = 12
MONEY = r"\$?\s?(-?[\d,]+\.\d{2})(?!\d)"
MONTH = r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?"
DATE = rf"(\d{{1,2}}/\d{{1,2}}/\d{{2,4}}|{MONTH}\s+\d{{1,2}},?\s+\d{{4}})"
UNITS = {"kwh": "kWh", "therm": "therms", "therms": "therms", "gallons": "gal", "gal": "gal", "ccf": "ccf"}
UNIT = r"(kWh|therms?|gallons|gal|ccf)\b"
# What this month cost comes before what's owed, which can include an older balance
AMOUNTS = (
    r"total current charges", r"current (?:month(?:'s)? )?charges", r"new charges", r"total (?:amount )?due",
    r"amount due", r"(?:auto ?pay|payment) amount", r"balance due", r"total",
)
# The rows of a bill's charges. Matched against one tidied line at a time: on whole pages, with their columns padded
# by hundreds of spaces, patterns like these take forever.
CHARGE = r"(-? ?\$ ?-?[\d,]+\.\d{2}|-?[\d,]+\.\d{2})( CR\b)?(?: |$)"
PER_UNIT = re.compile(  # Usage Charge 926 kWh $0.085700 $79.36
    rf"(\D[^$]{{2,60}}?) ([\d,]+(?:\.\d+)?) ?{UNIT} ?[@x×]? ?\$? ?(\d*\.\d{{2,7}}) {CHARGE}", re.I)
PERCENT = re.compile(rf"([A-Z][^$%]{{2,50}}?)(?: \$?([\d,]+\.\d{{2}}))?(?: @)? (-?\d+(?:\.\d+)?) ?% {CHARGE}", re.I)
FLAT = re.compile(rf"([A-Z][^$%\d]{{2,80}}?) {CHARGE}", re.I)
# Charges without a rate beside them that still follow usage: "Clean Energy Plan Rev", "Fuel Rider"
RIDER = re.compile(r"\b(adj|adjustment|rev|revenue|rider|surcharge)\b", re.I)
MAX_LINE = 300


class ScanError(Exception):
    pass


def pdf_text(data: bytes) -> tuple[str, str]:
    """The text as it's laid out, and in the order it was written. The first keeps the rows of a table together, but
    also weaves a sidebar into them; the second keeps the sidebar apart, but can tear a row's columns off it."""
    try:
        reader = pypdf.PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise ScanError("That PDF is password-protected")
        pages = reader.pages[:MAX_PAGES]
        text, written = ("\n".join(p.extract_text(extraction_mode=mode) or "" for p in pages)
                         for mode in ("layout", "plain"))
    except ScanError:
        raise
    except Exception as e:  # pypdf raises all sorts on damaged files
        raise ScanError("Couldn't read that PDF") from e
    if len(text.strip()) < 40:
        raise ScanError("That PDF is a picture without text. Take a photo or screenshot of the page instead.")
    return text, written


def tidy(text: str) -> str:
    """One space between words and no blank lines. PDFs keep their columns apart with long runs of spaces."""
    lines = (re.sub(r"\s+", " ", line).strip()[:MAX_LINE] for line in text.splitlines())
    return "\n".join(line for line in lines if line)


def number(text: str) -> float:
    return float(re.sub(r"[,$\s]", "", text))


def parse_date(text: str) -> date | None:
    text = re.sub(r"\s+", " ", text.replace(",", " ").replace(".", " ")).strip()
    word = re.sub(r"^([A-Za-z]{3})[a-z]*", r"\1", text)
    for value, fmt in ((text, "%m/%d/%Y"), (text, "%m/%d/%y"), (word, "%b %d %Y")):
        try:
            return datetime.strptime(value, fmt).date()  # noqa: DTZ007
        except ValueError:
            continue
    return None


def parse(text: str, services: list[dict], written: str = "") -> dict:
    """`written`: the same text in another order, for the charges when they don't add up in `text`."""
    text = tidy(text)
    service = _service(text, services)
    sections = _charges(text)
    lines = [line for s in sections for line in s["lines"]]
    amount = _amount(text)
    start, end = _period(text)
    dated = _labelled_date(text, r"(?:statement|bill(?:ing)?|invoice) date") or end or _labelled_date(text, "due date")
    wanted = service["unit"] if service else ""
    usage, unit = _usage(text, lines, wanted)
    rates = _rates(sections, wanted, usage, amount)
    if not rates and written:
        others = _charges(tidy(written))
        if rates := _rates(others, wanted, usage, amount):
            lines = [line for s in others for line in s["lines"]]
    return {
        "service_id": service["id"] if service else None,
        "amount": amount,
        "month": dated.isoformat()[:7] if dated else None,
        "period_start": start.isoformat() if start else None,
        "period_end": end.isoformat() if end else None,
        "usage": usage, "unit": unit, "lines": lines,
        "rates": rates,
    }


def _charges(text: str) -> list[dict]:
    """The itemised charges, one section per kind of energy: {"unit", "lines", "total"}.

    A section is the rows around those priced per unit, down to its total. Each line's `kind` says what it depends on:
    usage, a tax on everything above it, nothing (fixed), or a one-time credit.
    """
    rows = text.split("\n")
    sections, i = [], 0
    while i < len(rows):
        first = PER_UNIT.match(rows[i])
        if not first:
            i += 1
            continue
        section = {"unit": UNITS[first[3].lower()], "lines": [], "total": None}
        start = i
        while start and (m := FLAT.match(rows[start - 1])) and not re.search(r"total|balance|payment", m[1], re.I):
            start -= 1
        section["lines"] = [_flat(FLAT.match(r)) for r in rows[start:i]]
        for i in range(i, min(i + 60, len(rows))):  # noqa: B020
            row = rows[i]
            if m := PER_UNIT.match(row):
                if UNITS[m[3].lower()] != section["unit"]:
                    i -= 1
                    break
                section["lines"].append({
                    "name": m[1].strip(" .:-"), "kind": "usage", "quantity": number(m[2]), "rate": float(m[4]),
                    "amount": _signed(m[5], m[6]),
                })
            elif m := PERCENT.match(row):
                # a percentage of a named amount is a share of the energy charge; without one, or of more than all
                # the energy charges so far, it's a tax on the lot
                energy = sum(line["amount"] for line in section["lines"] if line["kind"] == "usage")
                share = m[2] and number(m[2]) <= energy + 0.01
                section["lines"].append({"name": m[1].strip(" .:-"), "kind": "usage" if share else "tax",
                                         "percent": float(m[3]), "amount": _signed(m[4], m[5])})
            elif m := FLAT.match(row):
                if re.match(r"sub-? ?total", m[1], re.I):
                    continue
                if re.search(r"total|charges$|balance|due", m[1], re.I):
                    section["total"] = _signed(m[2], m[3])
                    break
                section["lines"].append(_flat(m))
        section["lines"] = _without_headings(section["lines"], section["total"])
        sections.append(section)
        i += 1
    return [{**s, "lines": [{**line, "unit": s["unit"]} for line in s["lines"]]} for s in sections]


def _without_headings(lines: list[dict], total: float | None) -> list[dict]:
    """Some bills group their charges, each group under a heading with its sum: "Energy supply $11.55". Those would
    count twice. Only looked for when the charges come to more than the total, and only dropped if that settles it."""
    def off(rows: list[dict]) -> bool:
        return abs(sum(line["amount"] for line in rows) - total) > 0.05

    if total is None or not off(lines):
        return lines
    kept, group = [], []
    for line in reversed(lines):
        # neither a quantity nor a percentage beside it, and exactly what the rows below it come to
        plain = "quantity" not in line and "percent" not in line
        if plain and group and abs(sum(g["amount"] for g in group) - line["amount"]) < 0.005:
            group = []
            continue
        group.append(line)
        kept.append(line)
    kept.reverse()
    return lines if off(kept) else kept


def _signed(text: str, credit: str | None) -> float:
    amount = number(text)
    return -abs(amount) if credit else amount


def _flat(m: re.Match) -> dict:
    amount = _signed(m[2], m[3])
    return {"name": m[1].strip(" .:-"), "amount": amount,
            "kind": "credit" if amount < 0 else "usage" if RIDER.search(m[1]) else "fixed"}


def _rates(sections: list[dict], unit: str, usage: float | None, amount: float | None) -> dict | None:
    """What a unit really costs with everything that follows usage counted in, and what's left when nothing is used."""
    mine = [s for s in sections if s["unit"] == unit]
    if len(mine) != 1 or not usage:
        return None
    total = mine[0]["total"] if mine[0]["total"] is not None else amount
    if total is None:
        return None

    # Charges that don't add up to the total were misread, which photos do a lot, or something is missing
    if abs(sum(line["amount"] for line in mine[0]["lines"]) - total) > 0.05:
        return None

    def of(kind: str) -> float:
        return sum(line["amount"] for line in mine[0]["lines"] if line["kind"] == kind)

    tax = sum(line["percent"] for line in mine[0]["lines"] if line["kind"] == "tax") / 100
    per_unit = round(of("usage") * (1 + tax) / usage, 6)
    credit = round(-of("credit"), 2)
    return {"unit": unit, "per_unit": per_unit, "fixed": round(total + credit - per_unit * usage, 2), "credit": credit}


def _service(text: str, services: list[dict]) -> dict | None:
    """The one whose provider is named on the bill, else the only one of the kind it seems to be."""
    def mentions(s: dict) -> int:
        names = [n for n in re.split(r"[/,&]", s["provider"]) if len(n.strip()) > 2]
        return max((len(re.findall(re.escape(n.strip()), text, re.I)) for n in names), default=0)

    best = max(services, key=mentions, default=None)
    if best and mentions(best):
        return best
    counts = {k: len(re.findall(words, text, re.I)) for k, (*_, words) in kinds.KINDS.items()}
    kind = max(counts, key=lambda k: counts[k])
    same = [s for s in services if s["kind"] == kind]
    return same[0] if counts[kind] and len(same) == 1 else None


def _amount(text: str) -> float | None:
    for label in AMOUNTS:
        if m := re.search(rf"\b{label}\b[^\d$]{{0,80}}(?:{DATE}[^\d$]{{0,40}})?{MONEY}", text, re.I):
            return number(m[2])
    return None


def _period(text: str) -> tuple[date | None, date | None]:
    for m in re.finditer(rf"{DATE}\s*(?:-|–|—|to|through|thru)\s*{DATE}", text, re.I):
        start, end = parse_date(m[1]), parse_date(m[2])
        if start and end and 5 <= (end - start).days <= 100:
            return start, end
    return None, None


def _labelled_date(text: str, label: str) -> date | None:
    # in a row of boxes, the account or statement number can stand between a label and its date
    m = re.search(rf"{label}[^\d]{{0,60}}?(?:\d{{6,}}\s+)?{DATE}", text, re.I)
    return parse_date(m[1]) if m else None


def _usage(text: str, lines: list[dict], unit: str) -> tuple[float | None, str | None]:
    labelled = re.search(rf"{DATE} ?(?:-|–|—|to|through|thru) ?{DATE} ([\d,]+(?:\.\d+)?) ?{UNIT}", text, re.I)
    if labelled:
        found, name = number(labelled[3]), UNITS[labelled[4].lower()]
        if not unit or name == unit:
            return found, name
    labelled = re.search(
        rf"(?:total (?:usage|energy|consumption)|(?:energy|electricity|gas|water) (?:used?|usage|consumption)|usage)"
        rf"(?! charge)"
        rf"[^\d\n]{{0,60}}([\d,]+(?:\.\d+)?)\s*{UNIT}", text, re.I)
    if labelled:
        found, name = number(labelled[1]), UNITS[labelled[2].lower()]
    else:
        # each charge repeats the quantity it applies to; the largest is the whole month's
        amounts = re.finditer(rf"([\d,]*\d(?:\.\d+)?)\s*{UNIT}", text, re.I)
        every = [(number(m[1]), UNITS[m[2].lower()]) for m in amounts]
        if unit:
            every = [e for e in every if e[1] == unit]
        if not every:
            return None, None
        found, name = max(every)
    # a combined bill: the usage belongs to another service than the one being entered
    return (found, name) if not unit or name == unit else (None, None)
