import time

import pytest

from app import cycles, meter, months, rates, scan

# Made up, but shaped like a real tiered water bill: a free allowance, then ever dearer tiers
PLAN = {
    "starts": "2025-01", "per": 1000,
    "fees": [{"name": "Base", "amount": 70.0}, {"name": "Sewer", "amount": 30.0}],
    "tiers": [{"up_to": 3000, "rate": 0.0}, {"up_to": 7000, "rate": 12.9},
              {"up_to": 20000, "rate": 16.76}, {"up_to": None, "rate": 23.86}],
}


@pytest.mark.parametrize(("usage", "cost"), [
    (0, 100.0), (3000, 100.0), (4000, 112.9), (7000, 151.6), (7500, 159.98), (20000, 369.48), (27000, 536.5),
])
def test_each_tier_prices_only_the_usage_inside_it(usage, cost):
    assert rates.cost(PLAN, usage) == cost


@pytest.mark.parametrize("usage", [4000, 7000, 8000, 20000, 21000, 60000])
def test_usage_is_recovered_from_a_bill(usage):
    assert rates.usage_for(PLAN, rates.cost(PLAN, usage)) == usage


def test_usage_isnt_guessed():
    assert rates.usage_for(PLAN, 100.0) is None  # anything up to 3,000 costs this
    assert rates.usage_for(PLAN, 118.0) is None  # not a whole thousand: other prices applied
    cheap = {**PLAN, "per": 1, "tiers": [{"up_to": None, "rate": 0.12}]}
    assert rates.usage_for(cheap, 112.0) is None  # at 12 cents a unit, any bill would "fit"


def test_plan_in_effect():
    plans = [{"starts": "2024-01"}, {"starts": "2026-04"}]
    assert rates.in_effect(plans, "2023-12") is None
    assert rates.in_effect(plans, "2026-03")["starts"] == "2024-01"
    assert rates.in_effect(plans, "2026-04")["starts"] == "2026-04"


def test_months():
    assert months.add("2026-01", -1) == "2025-12"
    assert months.add("2025-12", 1) == "2026-01"
    assert months.from_title("July 2024") == "2024-07"
    assert months.from_title("2024") is None


# --- cycles ----------------------------------------------------------------------------
def reading(date, value, start=False):
    return {"date": date, "value": value, "cycle_start": start}


READINGS = [
    reading("2026-04-01", 10_000, True), reading("2026-05-01", 15_000, True), reading("2026-05-31", 25_000, True),
    reading("2026-06-10", 31_000),
]


def test_cycles_run_between_billing_readings_and_skip_gaps():
    done = cycles.split([reading("2025-01-01", 0, True), *READINGS])
    assert [(c["start"], c["days"], c["used"]) for c in done] == [("2026-04-01", 30, 5000), ("2026-05-01", 30, 10000)]


def test_current_cycle_is_projected_to_its_end():
    now = cycles.current(READINGS, [], [PLAN], "2026-06-11")
    assert (now["used"], now["days"], now["length"], now["projected"]) == (6000, 10, 30, 18000)
    assert now["cost"] == rates.cost(PLAN, 6000)
    assert now["projected_cost"] == rates.cost(PLAN, 18000)
    assert (now["tier"], now["next_tier_in"], now["next_rate"], now["stale"]) == (1, 1000, 16.76, False)


def test_daily_totals_continue_after_the_last_reading():
    daily = [{"date": "2026-06-10", "amount": 999}, {"date": "2026-06-11", "amount": 500},
             {"date": "2026-06-12", "amount": 700}]
    now = cycles.current(READINGS, daily, [PLAN], "2026-06-12")
    assert (now["used"], now["as_of"], now["days"]) == (7200, "2026-06-12", 12)


def test_a_smart_meter_alone_carries_on_from_an_estimated_start():
    daily = [{"date": f"2026-{m:02d}-{d:02d}", "amount": 100} for m in (11, 12) for d in range(1, 29)]
    readings = [reading("2026-07-15", 0, True), reading("2026-08-17", 9000, True)]
    now = cycles.current(readings, daily, [PLAN], "2026-12-28")
    assert (now["start"], now["start_estimated"], now["stale"]) == ("2026-12-17", True, False)
    assert (now["used"], now["as_of"], now["days"]) == (1200, "2026-12-28", 11)
    # not when the meter's totals begin after the cycle did
    late = [d for d in daily if d["date"] > "2026-12-20"]
    assert cycles.current([reading("2026-08-17", 0, True)], late, [PLAN], "2026-12-28")["stale"]


def test_the_last_day_of_the_month_is_kept_in_short_months():
    assert cycles.latest_start("2026-01-31", "2026-03-05") == "2026-02-28"
    assert cycles.latest_start("2026-01-31", "2026-04-01") == "2026-03-31"


def test_old_readings_are_called_stale():
    assert cycles.current(READINGS, [], [PLAN], "2026-12-28")["stale"]
    assert cycles.current([], [], [PLAN], "2026-12-28") is None


def test_nothing_is_projected_on_the_first_day():
    now = cycles.current([reading("2026-06-01", 5, True)], [], [PLAN], "2026-06-01")
    assert now["used"] == 0 and now["projected"] is None and now["projected_cost"] is None


# --- smart meter exports ---------------------------------------------------------------
def test_meter_hours_add_up_to_days():
    text = "Timestamp,Flow Rate (gpm),Volume (gal)\n2026-06-01 08:00,2.1,10.5\n2026-06-01 09:00,0,1.5\n2026-06-02,1,7\n"
    result = meter.parse(text, "gal")
    assert result == {"days": {"2026-06-01": 12.0, "2026-06-02": 7.0}, "column": "Volume (gal)"}


def test_meter_other_layouts():
    assert meter.parse("Date;Liters\n06/01/2026;100\n", "gal")["days"] == {"2026-06-01": 26.417}
    counter = "Exported by X\nDate,Meter reading (gal)\n2026-06-01,100\n2026-06-02,130\n2026-06-03,145\n"
    assert meter.parse(counter, "gal")["days"] == {"2026-06-02": 30.0, "2026-06-03": 15.0}
    assert meter.parse("Date,Usage (kWh)\n2026-06-01,21.4\n", "kWh")["days"] == {"2026-06-01": 21.4}


# Bluebot's own layout: comments above the table that look like a header, newest first, UTC and local side by side
BLUEBOT = """# Bluebot Flow Data (Gallon per minute)
# Columns: bucket_utc, bucket_local_<timezone>, total_flow_<unit>, avg_flow_rate_gpm, min_quality, avg_quality
bucket_utc,bucket_local_America/Denver,total_flow_UNIT,avg_flow_rate_gpm,min_quality,avg_quality
2026-11-02T06:50:00.000Z,2026-11-01T23:50:00-07:00,2,0.2,99,99.9
2026-11-01T07:50:00.000Z,2026-11-01T01:50:00-06:00,1,0.1,99,99.9
2026-11-01T07:50:00.000Z,2026-11-01T01:50:00-06:00,3,0.3,99,99.9
2026-11-01T05:50:00.000Z,2026-10-31T23:50:00-06:00,10,1,99,99.9
"""


def test_bluebot_export():
    result = meter.parse(BLUEBOT.replace("UNIT", "gallon"), "gal")
    # the local column decides the day wherever the server is, and the hour repeated in November counts twice
    assert result == {"days": {"2026-10-31": 10.0, "2026-11-01": 6.0}, "column": "total_flow_gallon"}
    assert meter.parse(BLUEBOT.replace("UNIT", "liter"), "gal")["days"]["2026-10-31"] == 2.642


def test_meter_rejects_what_it_cant_read():
    with pytest.raises(meter.MeterError):
        meter.parse("a,b\n1,2\n", "gal")
    with pytest.raises(meter.MeterError):
        meter.parse("Date,Gallons\nsoon,lots\n", "gal")


# --- bills -----------------------------------------------------------------------------
SERVICES = [
    {"id": 1, "name": "Electricity", "kind": "electricity", "provider": "Xcel", "unit": "kWh"},
    {"id": 2, "name": "Natural gas", "kind": "gas", "provider": "Black Hills", "unit": "therms"},
    {"id": 3, "name": "Trash", "kind": "trash", "provider": "Repub. Serv.", "unit": ""},
]
ELECTRIC = """
  XCEL ENERGY                         STATEMENT DATE   DUE DATE
  SERVICE ADDRESS 1 EXAMPLE ST        01/12/2026       02/02/2026
  Previous Balance                                      $140.00
  Payment Received                                     -$140.00
  ELECTRIC SERVICE  12/08/25 - 01/09/26  32 days
  Service & Facility                                      $7.10
  Energy Charge Winter       812 kWh    $0.080100        $65.04
  Trans Cost Adj             812 kWh    $0.002000         $1.62
  Total Current Charges                                  $95.31
  AMOUNT DUE                                             $95.31
"""


def test_electric_bill():
    d = scan.parse(ELECTRIC, SERVICES)
    assert (d["service_id"], d["amount"], d["month"], d["usage"], d["unit"]) == (1, 95.31, "2026-01", 812, "kWh")
    assert (d["period_start"], d["period_end"]) == ("2025-12-08", "2026-01-09")
    assert [(line["name"], line["kind"], line["amount"]) for line in d["lines"]] == [
        ("Service & Facility", "fixed", 7.1), ("Energy Charge Winter", "usage", 65.04),
        ("Trans Cost Adj", "usage", 1.62),
    ]


# The layout of a real Xcel bill, with made-up numbers: columns padded wide, a season's rates split in two, riders as
# percentages of the energy charge, a tax on the lot, a credit, and stray codes from the page's edge
PAD = " " * 180
XCEL = f"""
{PAD}SERVICE ADDRESS{PAD}ACCOUNT NUMBER{PAD}DUE DATE
{PAD}JO EXAMPLE{PAD}00-0000000-0{PAD}10/29/2026
{PAD}STATEMENT NUMBER   STATEMENT DATE{PAD}AMOUNT DUE
{PAD}900000001             10/09/2026{PAD}$84.90
 SUMMARY OF CURRENT CHARGES (detailed charges begin on page 2)
 Electricity Service{PAD}09/09/26 - 10/08/26     600 kWh{PAD}$84.90
 Previous Balance{PAD}As of 09/09{PAD}$270.26
 Current Charges{PAD}$84.90
 XCEL ENERGY PO BOX 8 DALLAS TX
 Total Energy{PAD}600  Actual{PAD}0  Actual{PAD}600  kWh
 DESCRIPTION{PAD}USAGE  UNITS{PAD}RATE{PAD}CHARGE
 Service & Facility{PAD}$7.00
 Usage Charge{PAD}400  kWh{PAD}$0.100000{PAD}$40.00
 Usage Charge{PAD}200  kWh{PAD}$0.080000{PAD}$16.00
 ECA Q4{PAD}56.00{PAD}50.00%{PAD}$28.00
 Savers Switch{PAD}- $10.00  CR
 Clean Energy Plan Rev{PAD}$1.00{PAD}ABCDEFGH
{PAD}IJKLMNOP
 Subtotal{PAD}$82.00
 Franchise Fee{PAD}3.00%{PAD}$2.76
 Total{PAD}$84.76
"""


def test_padded_columns_percentages_and_credits():
    began = time.monotonic()
    d = scan.parse(XCEL, SERVICES)
    assert time.monotonic() - began < 1  # this padding once took minutes
    assert (d["service_id"], d["amount"], d["month"], d["usage"]) == (1, 84.9, "2026-10", 600)
    kinds = {line["name"]: line["kind"] for line in d["lines"]}
    assert kinds == {"Service & Facility": "fixed", "Usage Charge": "usage", "ECA Q4": "usage",
                     "Savers Switch": "credit", "Clean Energy Plan Rev": "usage", "Franchise Fee": "tax"}
    # 85.00 follows usage, plus 3% tax; the credit isn't part of what a month costs
    assert d["rates"] == {"unit": "kWh", "per_unit": round(85 * 1.03 / 600, 6), "fixed": 7.21, "credit": 10.0}


def test_rates_are_only_given_when_the_charges_add_up():
    assert scan.parse(XCEL.replace("$28.00", "$23.00"), SERVICES)["rates"] is None


def test_two_kinds_of_energy_on_one_bill_stay_apart():
    text = """Xcel Energy bill
Service & Facility $5.00
Energy Charge 100 kWh $0.100000 $10.00
Total $15.00
Service & Facility $9.00
Usage Charge 20 therms $0.500000 $10.00
Total $19.00
Amount Due $34.00"""
    d = scan.parse(text, SERVICES)
    assert d["usage"] == 100 and d["rates"] == {"unit": "kWh", "per_unit": 0.1, "fixed": 5.0, "credit": 0}


# The layout of a real Black Hills bill, with made-up numbers: groups under headings with their sums, a tax that names
# what it's a percentage of, and a history of past months in a column beside the charges
GAS = """Black Hills Energy
Bill date: 12/3/2026
New charges: $43.23
40 Total Billable Therms
Delivery and distribution: Costs to bring energy to your address. $22.00
Billing Details for 11/04/26 - 12/02/26, 28 days.
Customer Charge $12.00
Volumetric Charge 40 Therms @ $0.25000 $10.00
GRSA Vol Charge 40 Therms @ $0.00 $0.00
Energy supply: Cost of natural gas. $16.00
Billing Details for 11/04/26 - 12/02/26, 28 days.
GCA Commodity Cost 40 Therms @ $0.30000 $12.00
GCA Upstream Cost 40 Therms @ $0.10000 $4.00
Other costs: Credits, adjustments and other charges. $4.00
DSMCA $1.00
DSMCA 40 Therms @ $0.05000 $2.00
EASBC $1.00
Taxes and fees: Local and state taxes and fees. $1.23
Franchise Fee $41.00 @ 3% $1.23
Total charges this month $43.23"""
GAS_RATES = {"unit": "therms", "per_unit": round(28 * 1.03 / 40, 6), "fixed": 14.39, "credit": 0}


def test_headings_with_sums_dont_count_twice():
    d = scan.parse(GAS, SERVICES)
    assert (d["service_id"], d["amount"], d["month"], d["usage"]) == (2, 43.23, "2026-12", 40)
    assert d["rates"] == GAS_RATES
    assert {line["name"]: line["kind"] for line in d["lines"]}["Franchise Fee"] == "tax"
    assert not any("supply" in line["name"] for line in d["lines"])
    # still nothing when a charge was misread
    assert scan.parse(GAS.replace("$0.30000 $12.00", "$0.30000 $17.00"), SERVICES)["rates"] is None


def test_a_sidebar_between_the_charges_is_read_the_other_way():
    woven = GAS.replace("DSMCA $1.00", "immediately and call 911 and then DSMCA $1.00")
    woven = woven.replace("Customer", "Apr 28 thm Customer")
    assert scan.parse(woven, SERVICES)["rates"] is None
    d = scan.parse(woven, SERVICES, GAS)
    assert d["rates"] == GAS_RATES and len(d["lines"]) == 9


def test_hostile_text_is_read_quickly():
    began = time.monotonic()
    for text in ("a " * 100_000, "a 1 kWh " * 25_000, " " * 200_000, "\n".join(["Aa $1.00"] * 25_000)):
        scan.parse(text, SERVICES)
    assert time.monotonic() - began < 5


def test_this_months_cost_wins_over_an_older_balance():
    text = ("Black Hills Energy\nBill date Jan 5, 2026\nCurrent charges $62.20\n"
            "Total amount due $124.40\nUsage 48.2 therms")
    d = scan.parse(text, SERVICES)
    assert (d["service_id"], d["amount"], d["month"], d["usage"]) == (2, 62.2, "2026-01", 48.2)


def test_unknown_bill_leaves_blanks():
    d = scan.parse("Thank you for your business", SERVICES)
    assert d["service_id"] is None and d["amount"] is None and d["month"] is None and d["lines"] == []
