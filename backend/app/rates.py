"""What usage costs under a rate plan, and the reverse.

A plan is a set of fixed fees plus tiers. Each tier's rate applies only to the usage inside it, per `per` units
(1000 for water billed by the thousand gallons, 1 for electricity). The last tier has no upper limit.
"""


def cost(plan: dict, usage: float) -> float:
    total = sum(f["amount"] for f in plan["fees"])
    low = 0.0
    for tier in plan["tiers"]:
        high = tier["up_to"]
        inside = max(0.0, (usage if high is None else min(usage, high)) - low)
        total += inside / plan["per"] * tier["rate"]
        if high is None or usage <= high:
            break
        low = high
    return round(total + 1e-9, 2)


def tier_at(plan: dict, usage: float) -> int:
    for i, tier in enumerate(plan["tiers"]):
        if tier["up_to"] is None or usage < tier["up_to"]:
            return i
    return max(0, len(plan["tiers"]) - 1)


def in_effect(plans: list[dict], month: str) -> dict | None:
    """The newest plan that had started by `month`."""
    started = [p for p in plans if p["starts"] <= month]
    return max(started, key=lambda p: p["starts"]) if started else None


def usage_for(plan: dict, amount: float) -> float | None:
    """The usage behind a bill, when it can be told for sure.

    Meters are billed in whole units, so the right plan lands on one to the cent. A plan with the wrong prices
    almost never does, which is what keeps this from guessing. Rates of a few cents would match anything, and an
    amount inside a free tier fits several answers; both give None.
    """
    low = 0.0
    for tier in plan["tiers"]:
        high = tier["up_to"]
        if tier["rate"] >= 0.5 and (high is None or amount <= cost(plan, high) + 0.02):
            units = round((low + (amount - cost(plan, low)) / tier["rate"] * plan["per"]) / plan["per"])
            usage = units * plan["per"]
            return usage if usage > low and abs(cost(plan, usage) - amount) <= 0.02 else None
        if high is None:
            return None
        low = high
    return None
