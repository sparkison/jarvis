import { describe, expect, it } from "vitest"

import type { Bill, Overview, Plan, Service } from "@/lib/api"
import { addMonths, compareYears, costOf, insights, monthsUpTo, planFor, spentPerTier, tierCosts, totalsByMonth } from "@/lib/costs"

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

describe("insights", () => {
  const overview = (services: Service[], bills: Bill[]): Overview => ({
    today: "2026-06-15", currency: "$", services, bills, plans: [], readings: [], daily: [], notes: {}, metered: {},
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
