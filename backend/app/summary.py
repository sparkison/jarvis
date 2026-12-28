"""What dash-manager shows about Jarvis: a few numbers, things worth a look, and the latest bills."""
from . import months

MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December")


def month_name(month: str) -> str:
    return MONTHS[int(month[5:]) - 1]


def money(amount: float, currency: str) -> str:
    return f"{'-' if amount < 0 else ''}{currency}{abs(amount):,.0f}"


def insights(services: list[dict], bills: list[dict], today: str, currency: str) -> list[dict]:
    """Bills that are late, stopped or jumped. The same rules as insights() in frontend/src/lib/costs.ts, and tested
    with the same cases."""
    this_month, found = today[:7], []
    for s in services:
        if not s["active"]:
            continue
        amounts = {b["month"]: b["amount"] for b in bills if b["service_id"] == s["id"]}
        last = max((m for m in amounts if m <= this_month), default=None)
        if not last:
            continue
        # a yearly pattern covers quarterly bills too: expected when last year had one that month
        missing, month = [], months.add(last, 1)
        while month <= this_month:
            if months.add(month, -12) in amounts:
                missing.append(month)
            month = months.add(month, 1)
        if last <= months.add(this_month, -6):
            found.append({"id": f"{s['id']}-ended-{last}", "level": "info", "months": [],
                          "text": f"No {s['name'].lower()} bill since {month_name(last)} {last[:4]}"})
        elif missing:
            names = " and ".join(month_name(m) for m in missing)
            found.append({"id": f"{s['id']}-missing-{missing[-1]}", "level": "info", "months": missing,
                          "text": f"{s['name']}: {names} {'aren’t' if len(missing) > 1 else 'isn’t'} entered yet"})
        now, before = amounts[last], amounts.get(months.add(last, -12))
        if last > months.add(this_month, -3) and before and now > before * 1.25 and now - before > 20:
            found.append({"id": f"{s['id']}-up-{last}", "level": "warning", "months": [],
                          "text": f"{s['name']} was {money(now - before, currency)} more than a year earlier"})
    return sorted(found, key=lambda n: n["level"] != "warning")


def household(home: dict, services: list[dict], bills: list[dict], today: str) -> dict:
    currency = home["currency"]
    notices = insights(services, bills, today, currency)
    active = {s["id"] for s in services if s["active"]}
    latest = max((b["month"] for b in bills if b["month"] <= today[:7] and b["service_id"] in active), default=None)
    # a month still waiting for a bill would look cheap, so then it's the one before
    if latest and any(latest in n["months"] for n in notices):
        latest = months.add(latest, -1)

    def total(first: str, last: str) -> str:
        return money(sum(b["amount"] for b in bills if first <= b["month"] <= last), currency)

    stats = [
        {"label": month_name(latest), "value": total(latest, latest)},
        {"label": f"{latest[:4]} so far", "value": total(f"{latest[:4]}-01", latest)},
    ] if latest else []
    names = {s["id"]: s["name"] for s in services}
    recent = [
        {"at": b["added_at"], "text": f"{names[b['service_id']]} for {month_name(b['month'])}: "
                                      f"{money(b['amount'], currency)}"}
        for b in sorted((b for b in bills if b["added_at"]), key=lambda b: b["added_at"], reverse=True)[:5]
    ]
    return {"stats": stats, "notices": [{k: n[k] for k in ("id", "level", "text")} for n in notices], "recent": recent}


def combine(parts: list[tuple[str, dict]]) -> dict:
    """With several households, each says which one it's about."""
    if len(parts) == 1:
        return parts[0][1]
    return {
        "stats": [{"label": f"{name}, {s['label']}", "value": s["value"]}
                  for name, p in parts for s in p["stats"][:1]][:6],
        "notices": [{**n, "text": f"{name}: {n['text']}"} for name, p in parts for n in p["notices"]][:20],
        "recent": sorted(({**r, "text": f"{name}: {r['text']}"} for name, p in parts for r in p["recent"]),
                         key=lambda r: r["at"], reverse=True)[:5],
    }
