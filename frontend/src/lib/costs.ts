import type { Bill, Kind, Overview, Plan, Service, UsageMonth } from "@/lib/api"
import { KINDS } from "@/lib/api"
import { formatChange, formatMoney, formatMonth, formatUsage, monthName } from "@/lib/format"

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number)
  const total = y * 12 + m - 1 + n
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`
}

/** The `count` months up to and including `last`, oldest first. */
export const monthsUpTo = (last: string, count: number) =>
  Array.from({ length: count }, (_, i) => addMonths(last, i - count + 1))

export const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100

// --- what usage costs; the same arithmetic as backend/app/rates.py --------------------------
export type Rates = Pick<Plan, "per" | "fees" | "tiers">

/** Cost of the usage inside each tier, fees not included. */
export function tierCosts(plan: Rates, usage: number): number[] {
  let low = 0
  return plan.tiers.map((t) => {
    const inside = Math.max(0, Math.min(usage, t.up_to ?? Infinity) - low)
    low = t.up_to ?? low
    return (inside / plan.per) * t.rate
  })
}
export const costOf = (plan: Rates, usage: number) => sum([...plan.fees.map((f) => f.amount), ...tierCosts(plan, usage)])

export const planFor = (plans: Plan[], month: string): Plan | undefined =>
  plans.filter((p) => p.starts <= month).sort((a, b) => b.starts.localeCompare(a.starts))[0]

// --- charts ----------------------------------------------------------------------------
export type MonthTotals = { month: string; total: number } & Partial<Record<Kind, number>>

export function totalsByMonth(bills: Bill[], services: Service[], months: string[]): MonthTotals[] {
  const kinds = new Map(services.map((s) => [s.id, s.kind]))
  const rows = new Map(months.map((m) => [m, { month: m, total: 0 } as MonthTotals]))
  for (const b of bills) {
    const row = rows.get(b.month)
    const kind = kinds.get(b.service_id)
    if (!row || !kind) continue
    row.total = sum([row.total, b.amount])
    row[kind] = sum([row[kind] ?? 0, b.amount])
  }
  return [...rows.values()]
}
export const kindsIn = (rows: MonthTotals[]) => KINDS.filter((k) => rows.some((r) => r[k]))

// --- comparing years -------------------------------------------------------------------
export type YearComparison = { service: Service; now: number; before: number; through: string | null }

/** Each service up to its latest bill this year, against the same months last year, so a bill that hasn't
 *  arrived yet doesn't look like money saved. Bills entered ahead, after `last`, don't count yet. */
export function compareYears(bills: Bill[], services: Service[], year: number, last: string): YearComparison[] {
  return services.flatMap((service) => {
    const mine = bills.filter((b) => b.service_id === service.id)
    const now = mine.filter((b) => b.month.startsWith(`${year}-`) && b.month <= last)
    const before = mine.filter((b) => b.month.startsWith(`${year - 1}-`))
    if (!now.length) return []
    const through = now.map((b) => b.month).sort().at(-1)!
    const limit = addMonths(through, -12)
    return [{
      service, through,
      now: sum(now.map((b) => b.amount)),
      before: sum(before.filter((b) => b.month <= limit).map((b) => b.amount)),
    }]
  })
}

// --- things worth a look ---------------------------------------------------------------
export type Insight = {
  id: string
  tone: "warn" | "info"
  service: Service
  title: string
  detail: string
  /** Months whose bill hasn't been entered */
  missing?: string[]
}

export function insights(data: Overview): Insight[] {
  const thisMonth = data.today.slice(0, 7)
  const result: Insight[] = []
  for (const s of data.services.filter((x) => x.active)) {
    const amounts = new Map(data.bills.filter((b) => b.service_id === s.id).map((b) => [b.month, b.amount]))
    const last = [...amounts.keys()].filter((m) => m <= thisMonth).sort().at(-1)
    if (!last) continue

    // a yearly pattern covers quarterly bills too: expected when last year had one that month
    const missing: string[] = []
    for (let m = addMonths(last, 1); m <= thisMonth; m = addMonths(m, 1)) if (amounts.has(addMonths(m, -12))) missing.push(m)
    if (last <= addMonths(thisMonth, -6)) {
      result.push({
        id: `${s.id}-ended`, tone: "info", service: s, title: `No ${s.name.toLowerCase()} bill since ${formatMonth(last)}`,
        detail: "Add what’s missing on the Bills tab, or hide it in Settings if you no longer pay for it.",
      })
    } else if (missing.length) {
      const names = missing.map((m) => monthName(m, "long")).join(" and ")
      result.push({
        id: `${s.id}-missing`, tone: "info", service: s, missing,
        title: `${s.name}: ${names} ${missing.length > 1 ? "aren’t" : "isn’t"} entered yet`,
        detail: `${formatMonth(addMonths(missing[0], -12))} was ${formatMoney(amounts.get(addMonths(missing[0], -12)), data.currency)}.`,
      })
    }

    const now = amounts.get(last)!
    const before = amounts.get(addMonths(last, -12))
    if (last > addMonths(thisMonth, -3) && before && now > before * 1.25 && now - before > 20) {
      const usage = data.metered[s.id]?.usage ?? []
      const used = (m: string) => usage.find((u) => u.month === addMonths(m, -s.lag))
      const [a, b] = [used(last), used(addMonths(last, -12))]
      result.push({
        id: `${s.id}-up`, tone: "warn", service: s,
        title: `${s.name} was ${formatMoney(now - before, data.currency, false)} more than a year earlier`,
        detail:
          `${formatMonth(last)}: ${formatMoney(now, data.currency)}, ${formatChange(now, before)}.` +
          (a && b ? ` Usage went from ${formatUsage(b.amount, s.unit)} to ${formatUsage(a.amount, s.unit)}.` : ""),
      })
    }
  }
  return result.sort((a, b) => Number(b.tone === "warn") - Number(a.tone === "warn"))
}

/** What each tier cost over these months, at the rates then in effect. Months without rates are left out. */
export function spentPerTier(usage: UsageMonth[], plans: Plan[], current: Plan): number[] {
  const totals = current.tiers.map(() => 0)
  for (const u of usage) {
    const plan = planFor(plans, u.month)
    if (plan?.tiers.length !== current.tiers.length) continue
    tierCosts(plan, u.amount).forEach((c, i) => (totals[i] += c))
  }
  return totals.map((t) => sum([t]))
}
