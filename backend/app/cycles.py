"""Billing cycles from meter readings, and where the current one is heading."""
import calendar
from datetime import date
from statistics import median

from . import rates

NORMAL = range(15, 46)  # days; anything longer is a gap in the readings, not a cycle
STALE = 45


def days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def split(readings: list[dict]) -> list[dict]:
    """Finished cycles: from each billing reading to the next. `readings` are in date order."""
    starts = [r for r in readings if r["cycle_start"]]
    result = []
    for a, b in zip(starts, starts[1:], strict=False):
        length, used = days(a["date"], b["date"]), b["value"] - a["value"]
        if length in NORMAL and used >= 0:
            result.append({"start": a["date"], "end": b["date"], "days": length, "used": used})
    return result


def latest_start(last: str, today: str) -> str:
    """When the cycle around `today` began, if bills kept being made up on the same day of the month."""
    y, m, day = map(int, last.split("-"))
    start = last
    while True:
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
        following = date(y, m, min(day, calendar.monthrange(y, m)[1])).isoformat()
        if following > today:
            return start
        start = following


def current(readings: list[dict], daily: list[dict], plans: list[dict], today: str) -> dict | None:
    """The cycle in progress: meter readings, continued by the smart meter's daily totals after the last one."""
    starts = [r for r in readings if r["cycle_start"] and r["date"] <= today]
    if not starts:
        return None
    start = starts[-1]
    last = [r for r in readings if start["date"] <= r["date"] <= today][-1]
    later = [d for d in daily if last["date"] < d["date"] <= today]
    as_of = later[-1]["date"] if later else last["date"]
    used = max(0.0, last["value"] - start["value"]) + sum(d["amount"] for d in later)
    # Nobody reads the meter by hand once a smart one is in, so its totals carry on alone from an estimated start
    estimated = False
    if days(start["date"], today) > STALE and daily:
        begun = latest_start(start["date"], today)
        since = [d for d in daily if begun <= d["date"] <= today]
        if since and daily[0]["date"] <= begun:
            start, estimated = {"date": begun}, True
            as_of, used = since[-1]["date"], sum(d["amount"] for d in since)
    recent = [c["days"] for c in split(readings)[-12:]]
    length = round(median(recent)) if recent else 30
    elapsed = days(start["date"], as_of)
    result = {
        "start": start["date"], "start_estimated": estimated, "as_of": as_of, "days": elapsed,
        "length": length, "used": used,
        # too old to say anything about the bill to come
        "stale": days(as_of, today) > 14 or days(start["date"], today) > STALE,
        "per_day": used / elapsed if elapsed else None,
        "projected": max(used, used / elapsed * length) if elapsed else None,
        "cost": None, "projected_cost": None, "tier": None, "next_tier_in": None, "next_rate": None,
    }
    if plan := rates.in_effect(plans, start["date"][:7]):
        tier = rates.tier_at(plan, used)
        upper = plan["tiers"][tier]["up_to"] if plan["tiers"] else None
        result |= {
            "cost": rates.cost(plan, used), "tier": tier,
            "projected_cost": rates.cost(plan, result["projected"]) if elapsed else None,
            "next_tier_in": upper - used if upper is not None else None,
            "next_rate": plan["tiers"][tier + 1]["rate"] if upper is not None else None,
        }
    return result
