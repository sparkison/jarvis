"""Daily totals from a smart meter's CSV export (Bluebot, Flume, a utility's portal...).

Exports differ, so the columns are recognised by their titles: one with a date or time, one with a volume or energy.
"""
import csv
import io
import re
from collections import defaultdict
from datetime import datetime

# column-title pattern: how many gallons one is
VOLUMES = [
    (r"gal", 1.0), (r"\bm3\b|m³|cubic met", 264.172052), (r"ft3|ft³|cubic f|\bcf\b", 7.48051948),
    (r"\bccf\b", 748.051948), (r"lit(er|re)s?|\bl\b", 0.264172052),
]
NOT_TOTALS = re.compile(r"rate|speed|per min|gpm|lpm|/ ?min|/ ?m\b|temp|signal|battery|cost|price|\$|average|avg", re.I)
WHEN = re.compile(r"date|time|day|hour|start|local|utc", re.I)
AMOUNT = re.compile(r"gal|m3|m³|ft3|ft³|ccf|lit(er|re)|kwh|therm|volume|usage|used|consum|total|amount|flow", re.I)
COUNTER = re.compile(r"reading|cumulative|totali[sz]er|lifetime|odometer", re.I)
FORMATS = ("%m/%d/%Y %H:%M:%S", "%m/%d/%Y %H:%M", "%m/%d/%Y %I:%M:%S %p", "%m/%d/%Y %I:%M %p", "%m/%d/%Y",
           "%m/%d/%y %H:%M", "%m/%d/%y", "%b %d, %Y", "%B %d, %Y")


class MeterError(Exception):
    pass


def parse_when(text: str) -> datetime | None:
    text = text.strip()
    if re.fullmatch(r"\d{10}(\d{3})?", text):
        return datetime.fromtimestamp(int(text[:10])).astimezone()
    try:
        d = datetime.fromisoformat(text)
        # UTC goes to the server's time zone, so days are local days. Any other offset is local time already.
        return d.astimezone() if d.tzinfo and not d.utcoffset() else d
    except ValueError:
        pass
    for fmt in FORMATS:
        try:
            return datetime.strptime(text, fmt)  # noqa: DTZ007
        except ValueError:
            continue
    return None


def number(text: str) -> float | None:
    try:
        return float(re.sub(r"[,\s]|gal(lons)?|kwh", "", text, flags=re.I))
    except ValueError:
        return None


def parse(text: str, unit: str) -> dict:
    """{"days": {date: amount}, "column": the title used}"""
    # comments above the table can look like its header
    text = "\n".join(line for line in text.lstrip("\ufeff").splitlines() if not line.startswith("#"))
    try:
        dialect = csv.Sniffer().sniff(text[:4000], ",;\t")
    except csv.Error:
        dialect = csv.excel
    rows = list(csv.reader(io.StringIO(text), dialect))
    for i, header in enumerate(rows[:20]):
        dated = [n for n, c in enumerate(header) if WHEN.search(c) and not AMOUNT.search(c)]
        when = next((n for n in dated if "local" in header[n].lower()), dated[0] if dated else None)
        options = [n for n, c in enumerate(header) if n != when and AMOUNT.search(c) and not NOT_TOTALS.search(c)]
        if when is not None and options:
            # prefer a title that names a unit
            column = next((n for n in options if _scale(header[n], unit) is not None), options[0])
            return _totals(rows[i + 1:], when, column, header[column].strip(), unit)
    raise MeterError("Couldn't find a date column and a usage column in that file")


def _scale(title: str, unit: str) -> float | None:
    if unit != "gal":
        return 1.0 if unit and unit.lower().rstrip("s") in title.lower() else None
    return next((gallons for words, gallons in reversed(VOLUMES) if re.search(words, title, re.I)), None)


def _totals(rows: list[list[str]], when: int, column: int, title: str, unit: str) -> dict:
    points = []
    for row in rows:
        if len(row) <= max(when, column):
            continue
        at, amount = parse_when(row[when]), number(row[column])
        if at and amount is not None and 0 <= amount < 1e9:
            points.append((at.replace(tzinfo=None), amount))
    if not points:
        raise MeterError(f"No usable rows: the “{title}” column has no numbers with dates beside them")
    points.sort()
    if COUNTER.search(title):  # a running counter, so usage is the difference
        points = [(b[0], max(0.0, b[1] - a[1])) for a, b in zip(points, points[1:], strict=False)]
    scale = _scale(title, unit) or 1.0
    totals: dict[str, float] = defaultdict(float)
    for at, amount in points:
        totals[at.date().isoformat()] += amount * scale
    return {"days": {d: round(v, 3) for d, v in totals.items()}, "column": title}
