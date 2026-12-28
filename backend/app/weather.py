"""Weather from Open-Meteo: free for home use, without a key. It's only ever told a town, never an address."""
import time

import httpx

SEARCH = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST = "https://api.open-meteo.com/v1/forecast"
TIMEOUT = 8
KEEP = 30 * 60  # seconds
FAHRENHEIT = {"US", "PR", "GU", "VI", "BS", "BZ", "KY", "LR", "PW"}
PAST, AHEAD = 7, 3  # days of rain to add up, today counting as ahead

_kept: dict[tuple, tuple[float, dict]] = {}


def search(text: str) -> list[dict]:
    """Towns by name or postcode, the likeliest first."""
    res = httpx.get(SEARCH, params={"name": text, "count": 8, "language": "en"}, timeout=TIMEOUT)
    res.raise_for_status()

    def region(r: dict) -> str:
        country = "" if r.get("country_code") == "US" else r.get("country")  # a US state says enough
        return ", ".join(x for x in (r.get("admin1"), country) if x)

    return [
        {"name": r["name"], "region": region(r), "country_code": r.get("country_code", ""),
         "latitude": r["latitude"], "longitude": r["longitude"]}
        for r in res.json().get("results", []) if r.get("feature_code", "").startswith("PPL")
    ]


def forecast(place: dict) -> dict:
    us = place["country_code"] in FAHRENHEIT
    key = (place["latitude"], place["longitude"], us)
    if key in _kept and time.monotonic() - _kept[key][0] < KEEP:
        return _kept[key][1]
    res = httpx.get(FORECAST, timeout=TIMEOUT, params={
        "latitude": place["latitude"], "longitude": place["longitude"], "timezone": "auto",
        "current": "temperature_2m,weather_code,is_day",
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum",
        "past_days": PAST, "forecast_days": AHEAD,
        "temperature_unit": "fahrenheit" if us else "celsius", "precipitation_unit": "inch" if us else "mm",
    })
    res.raise_for_status()
    result = summarise(res.json(), "in" if us else "mm")
    _kept[key] = (time.monotonic(), result)
    return result


def summarise(data: dict, unit: str) -> dict:
    now, daily = data["current"], data["daily"]
    wet = [p or 0 for p in daily["precipitation_sum"]]
    return {
        "temperature": now["temperature_2m"], "code": now["weather_code"], "is_day": bool(now["is_day"]),
        "days": [
            {"date": day, "code": code, "high": high, "low": low}
            for day, code, high, low in list(zip(daily["time"], daily["weather_code"], daily["temperature_2m_max"],
                                                 daily["temperature_2m_min"], strict=True))[PAST:]
        ],
        "wet_unit": unit, "wet_past": round(sum(wet[:PAST]), 2), "wet_ahead": round(sum(wet[PAST:]), 2),
    }
