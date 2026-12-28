import { describe, expect, it } from "vitest"

import type { Bill, Overview, Plan, Service } from "@/lib/api"
import { addMonths, againstYear, compareYears, costOf, explainChange, insights, monthsUpTo, overlayYears, planFor, priceUnit, spentPerTier, tierCosts, totalsByMonth } from "@/lib/costs"

const service = (id: number, kind: Service["kind"], extra: Partial<Service> = {}): Service => ({
  id, kind, name: kind, provider: "", unit: "", lag: 0, utility: true, active: true, ...extra,
})
const bill = (service_id: number, month: string, amount: number): Bill => ({
  id: 0, service_id, month, amount, note: "", source: "manual", file: null,
})
const plan: Plan = {
  id: 1, service_id: 1, name: "", starts: "2025-01", per: 1000,
  fees: [{ name: "Base", amount: 70 }, { name: "Sewer", amount: 30 }],
  tiers: [{ up_to: 3000, rate: 0 }, { up_to: 7000, rate: 12.9 }, { up_to: 20000, rate: 16.76 }, { up_to: null, rate: 23.86 }],
}

describe("months", () => {
  it("crosses years", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12")
    expect(monthsUpTo("2026-02", 3)).toEqual(["2025-12", "2026-01", "2026-02"])
  })
})

describe("rates", () => {
  // the same cases as backend/tests/test_core.py, because both sides do this sum
  it.each([[0, 100], [3000, 100], [4000, 112.9], [7000, 151.6], [7500, 159.98], [20000, 369.48], [27000, 536.5]])(
    "%i costs %f", (usage, cost) => expect(costOf(plan, usage)).toBeCloseTo(cost, 2),
  )
  it("splits by tier", () => {
    expect(tierCosts(plan, 8000).map((c) => Math.round(c * 100) / 100)).toEqual([0, 51.6, 16.76, 0])
  })
  it("uses the rates of the time", () => {
    const newer = { ...plan, starts: "2026-04", tiers: plan.tiers.map((t) => ({ ...t, rate: t.rate * 2 })) }
    expect(planFor([plan, newer], "2026-03")).toBe(plan)
    expect(planFor([plan, newer], "2024-12")).toBeUndefined()
    const use = (month: string) => ({ month, amount: 8000, estimated: false, bill: null, expected: null })
    expect(spentPerTier([use("2026-03"), use("2026-04")], [plan, newer], newer)).toEqual([0, 154.8, 50.28, 0])
  })
})

describe("totals", () => {
  it("adds services of one kind together", () => {
    const rows = totalsByMonth(
      [bill(1, "2026-01", 10.1), bill(2, "2026-01", 20.2), bill(1, "2025-01", 99)],
      [service(1, "other"), service(2, "other")], ["2026-01", "2026-02"],
    )
    expect(rows).toEqual([{ month: "2026-01", total: 30.3, other: 30.3 }, { month: "2026-02", total: 0 }])
  })
  it("compares only the months this year has reached", () => {
    const bills = [bill(1, "2025-01", 10), bill(1, "2025-02", 10), bill(1, "2025-03", 10), bill(1, "2026-01", 12), bill(1, "2026-02", 12), bill(2, "2025-01", 50)]
    const [first, ...rest] = compareYears(bills, [service(1, "gas"), service(2, "internet")], 2026, "2026-02")
    expect(first).toMatchObject({ now: 24, before: 20, through: "2026-02" })
    expect(rest).toEqual([])
    const ahead = [...bills, bill(1, "2026-03", 500)]
    expect(compareYears(ahead, [service(1, "gas")], 2026, "2026-02")[0]).toMatchObject({ now: 24, before: 20 })
  })
})

describe("any two years", () => {
  const bills = [bill(1, "2023-01", 5), bill(1, "2023-03", 5), bill(1, "2025-01", 10), bill(1, "2026-01", 12), bill(1, "2026-02", 12), bill(2, "2023-01", 50)]
  const services = [service(1, "gas"), service(2, "internet")]
  it("skips the years between, and still stops at the same month", () => {
    expect(compareYears(bills, services, 2026, "2026-02", 2023)[0]).toMatchObject({ now: 24, before: 5, through: "2026-02" })
    expect(compareYears(bills, services, 2026, "2026-02")[0]).toMatchObject({ now: 24, before: 10 })
  })
  it("starts both years where a service began", () => {
    const began = [bill(1, "2021-12", 100), ...monthsUpTo("2022-12", 12).map((m) => bill(1, m, 110))]
    expect(compareYears(began, services, 2022, "2022-12")[0]).toMatchObject({ now: 110, before: 100, from: "2022-12" })
    expect(compareYears(began, services, 2022, "2022-06")[0]).toMatchObject({ now: 660, before: 0, from: null })
  })
  it("leaves out what only one of them has", () => {
    const against = againstYear(bills, services, 2026, "2026-02", 2023)
    expect(against).toMatchObject({ now: 24, before: 5 })
    expect(against!.skipped.map((s) => s.id)).toEqual([2])
  })
})

describe("insights", () => {
  const overview = (services: Service[], bills: Bill[]): Overview => ({
    today: "2026-06-15", currency: "$", household: { id: 1, name: "Home", description: "", currency: "$", place: null }, services, bills, plans: [], readings: [], daily: [], notes: {}, metered: {},
  })
  const ids = (o: Overview) => insights(o).map((i) => i.id)
  const monthly = (id: number, from: string, count: number, amount = 50) =>
    Array.from({ length: count }, (_, i) => bill(id, addMonths(from, i), amount))

  it("is quiet when all is well", () => {
    expect(ids(overview([service(1, "gas")], monthly(1, "2025-01", 18)))).toEqual([])
  })
  it("knows a quarterly bill isn't late", () => {
    const quarterly = ["2025-01", "2025-04", "2025-07", "2026-01", "2026-04"].map((m) => bill(1, m, 100))
    expect(ids(overview([service(1, "trash")], quarterly))).toEqual([])
    const [missing] = insights(overview([service(1, "trash")], quarterly.slice(0, -1)))
    expect(missing).toMatchObject({ id: "1-missing", missing: ["2026-04"] })
  })
  it("notices a jump, and a service that ended", () => {
    const water = [...monthly(1, "2025-01", 17), bill(1, "2026-06", 200)]
    expect(ids(overview([service(1, "water"), service(2, "internet")], [...water, ...monthly(2, "2025-01", 10)]))).toEqual(["1-up", "2-ended"])
  })
  it("ignores hidden services", () => {
    expect(ids(overview([service(1, "internet", { active: false })], monthly(1, "2025-01", 5)))).toEqual([])
  })
})

describe("years against each other", () => {
  const services = [service(1, "gas"), service(2, "water"), service(3, "internet")]
  const months = (id: number, year: number, count: number, amount: number) =>
    Array.from({ length: count }, (_, i) => bill(id, addMonths(`${year}-01`, i), amount))
  const bills = [...months(1, 2025, 12, 50), ...months(1, 2026, 6, 40), ...months(2, 2025, 12, 100), ...months(2, 2026, 5, 130), ...months(3, 2025, 12, 70)]
  const data: Overview = { today: "2026-06-15", currency: "$", household: { id: 1, name: "Home", description: "", currency: "$", place: null }, services, bills, plans: [], readings: [], daily: [], notes: {}, metered: {} }

  it("counts only what both years have", () => {
    const result = againstYear(bills, services, 2026, "2026-06")!
    expect(result).toMatchObject({ now: 240 + 650, before: 300 + 500 })
    expect([result.up?.service.id, result.down?.service.id, result.skipped.map((s) => s.id)]).toEqual([2, 1, [3]])
  })
  it("has nothing to say about a first year, or bills entered ahead", () => {
    expect(againstYear(bills, services, 2025, "2026-06")).toBeNull()
    expect(againstYear([...bills, bill(1, "2027-01", 9)], services, 2027, "2026-06")).toBeNull()
  })
  it("overlays stop where the newest year is complete", () => {
    const all = overlayYears(data, services.slice(0, 2), [2026, 2025])
    expect([all.years, all.end]).toEqual([[2026, 2025], 5]) // June still waits for water
    expect(all.months.get(2026)).toEqual([170, 170, 170, 170, 170, ...Array(7).fill(null)])
    expect(all.months.get(2025)![11]).toBe(150)
    expect(overlayYears(data, services, [2025]).end).toBe(12)
  })
  it("tells which services a year lacks", () => {
    expect(overlayYears(data, services, [2026, 2025]).missing).toEqual([{ name: "internet", years: [2026] }])
  })
})

describe("more use or higher prices", () => {
  const power = service(1, "electricity", { unit: "kWh" })
  const used = (month: string, amount: number, estimated = false) => ({ month, amount, estimated, bill: null, expected: null })
  const make = (s: Service, bills: Bill[], usage: ReturnType<typeof used>[], plans: Plan[] = []) =>
    ({ today: "2026-12-28", currency: "$", services: [s], bills, plans, metered: { [s.id]: { usage, cycles: [], current: null } } }) as unknown as Overview

  it("splits by the average price without rates", () => {
    const data = make(power, [bill(1, "2025-01", 100), bill(1, "2026-01", 180), bill(1, "2026-02", 999)], [used("2025-01", 1000), used("2026-01", 1200), used("2026-02", 5000)])
    expect(explainChange(data, power, 2026, 2025, 12)).toMatchObject({ months: 1, fromUsage: 20, fromPrice: 60, byRates: false, now: { cost: 180, used: 1200 } })
  })
  it("knows a pure price rise and pure extra use", () => {
    const same = make(power, [bill(1, "2025-01", 100), bill(1, "2026-01", 130)], [used("2025-01", 1000), used("2026-01", 1000)])
    expect(explainChange(same, power, 2026, 2025, 12)).toMatchObject({ fromUsage: 0, fromPrice: 30 })
  })
  it("uses the earlier rates, so fees and tiers aren't taken for price, and minds the lag", () => {
    const water = service(1, "water", { unit: "gal", lag: 1 })
    // the same rates in both years: going from 4,000 to 8,000 gal is all usage, though the average price drops
    const bills = [bill(1, "2025-06", 112.9), bill(1, "2026-06", 168.36)]
    const data = make(water, bills, [used("2025-05", 4000), used("2026-05", 8000)], [plan])
    const found = explainChange(data, water, 2026, 2025, 6)!
    expect(found).toMatchObject({ byRates: true, fromPrice: 0 })
    expect(found.fromUsage).toBeCloseTo(55.46, 2)
    expect(explainChange(data, water, 2026, 2025, 5)).toBeNull()
  })
  it("has nothing to say without usage in both years", () => {
    expect(explainChange(make(power, [bill(1, "2025-01", 100), bill(1, "2026-01", 130)], [used("2026-01", 1000)]), power, 2026, 2025, 12)).toBeNull()
  })
  it("names what a price is per", () => {
    const of = (unit: string) => { const s = service(1, "gas", { unit }); return priceUnit(make(s, [], []), s) }
    expect(["kWh", "therms", "gal", "CCF"].map(of)).toEqual(["kWh", "therm", "1,000 gal", "CCF"])
  })
})
