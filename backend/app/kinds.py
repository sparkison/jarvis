"""The kinds of household cost Jarvis knows, and how to recognise them from a column title or a bill."""
import re

# kind: (name, unit, counts as a utility, words that give it away)
KINDS = {
    "electricity": ("Electricity", "kWh", True, r"xcel|excel|electric|power|energy|edison"),
    "gas": ("Natural gas", "therms", True, r"black hills|\bgas\b|propane"),
    "water": ("Water", "gal", True, r"water|sewer"),
    "trash": ("Trash", "", True, r"trash|waste|garbage|recycl|repub|gallegos|\bgsi\b"),
    "internet": ("Internet", "", True, r"internet|\btds\b|xfinity|comcast|fiber|broadband|phone"),
    "groceries": ("Groceries", "", False, r"grocer|\bfood\b"),
    "insurance": ("Insurance", "", False, r"insurance"),
    "other": ("Other", "", False, r"(?!)"),
}
STARTERS = ("electricity", "gas", "water", "trash", "internet")


def guess(text: str) -> str:
    return next((k for k, (*_, words) in KINDS.items() if re.search(words, text, re.I)), "other")


def new_service(kind: str, name: str = "", provider: str = "") -> dict:
    title, unit, utility, _ = KINDS[kind]
    return {"name": name or title, "kind": kind, "provider": provider, "unit": unit, "utility": int(utility)}
