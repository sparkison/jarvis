"""Months as "YYYY-MM" text, which sorts and compares the way dates do."""
import re

NAMES = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")


def add(month: str, n: int) -> str:
    year, m = map(int, month.split("-"))
    total = year * 12 + m - 1 + n
    return f"{total // 12:04d}-{total % 12 + 1:02d}"


def number(name: str) -> int | None:
    """1-12 from "Jan", "January"..."""
    key = name.strip().lower()[:3]
    return NAMES.index(key) + 1 if key in NAMES else None


def from_title(title: str) -> str | None:
    """ "Sep 2026" or "July 2024" -> "2026-09" """
    m = re.fullmatch(r"\s*([A-Za-z]{3,9})\.?\s+(\d{4})\s*", title)
    n = number(m[1]) if m else None
    return f"{m[2]}-{n:02d}" if n else None
