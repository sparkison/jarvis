import type { Bill, Kind, Overview, Plan, Service, UsageMonth } from "@/lib/api"
import { KINDS } from "@/lib/api"
import { formatChange, formatMoney, formatMonth, formatNumber, formatUsage, monthName } from "@/lib/format"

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
export type YearComparison = { service: Service; now: number; before: number; through: string | null; /** Where both years start, when the service began partway through the earlier one */ from: string | null }

/** Each service up to its latest bill in `year`, against the same months of an earlier one, so a bill that hasn't
 *  arrived yet doesn't look like money saved. Nor does a service that began partway through the earlier year look
 *  like it got dearer: both years then start at that month. Bills entered ahead, after `last`, don't count yet. */
export function compareYears(bills: Bill[], services: Service[], year: number, last: string, earlier = year - 1): YearComparison[] {
  return services.flatMap((service) => {
    const mine = bills.filter((b) => b.service_id === service.id)
    const now = mine.filter((b) => b.month.startsWith(`${year}-`) && b.month <= last)
    const before = mine.filter((b) => b.month.startsWith(`${earlier}-`))
    if (!now.length) return []
    const through = now.map((b) => b.month).sort().at(-1)!
    const limit = `${earlier}${through.slice(4)}`
    const began = mine.map((b) => b.month).sort()[0]
    const start = began.startsWith(`${earlier}-`) && began <= limit ? began.slice(4) : "-01"
    const cut = now.filter((b) => b.month.slice(4) < start).length > 0
    return [{
      service, through,
      from: cut ? `${year}${start}` : null,
      now: sum(now.filter((b) => b.month.slice(4) >= start).map((b) => b.amount)),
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

/** How far the bills have come: the latest month with any, and the latest with all of them. A month still waiting
 *  for bills would pull averages and trends down. Null without bills. */
export function lastMonths(data: Overview, services: Service[]) {
  const ids = new Set(services.map((s) => s.id))
  const latest = data.bills.filter((b) => ids.has(b.service_id) && b.month <= data.today.slice(0, 7)).map((b) => b.month).sort().at(-1)
  if (!latest) return null
  const problems = insights({ ...data, services })
  const waiting = problems.filter((p) => p.missing?.includes(latest)).map((p) => p.service)
  return { latest, complete: waiting.length ? addMonths(latest, -1) : latest, waiting, problems }
}

// --- a year against an earlier one ---------------------------------------------------
export type Against = {
  now: number
  before: number
  up: YearComparison | null
  down: YearComparison | null
  /** Billed in only one of the two years, so left out of the sums */
  skipped: Service[]
}

/** Only services billed in both years count, each for the same months. Null when there are none. */
export function againstYear(bills: Bill[], services: Service[], year: number, last: string, earlier = year - 1): Against | null {
  const compared = compareYears(bills, services, year, last, earlier).filter((c) => c.before)
  if (!compared.length) return null
  const diff = (c: YearComparison) => c.now - c.before
  const sorted = [...compared].sort((a, b) => diff(b) - diff(a))
  const both = new Set(compared.map((c) => c.service.id))
  const billed = new Set(bills.filter((b) => b.month <= last && [year, earlier].includes(Number(b.month.slice(0, 4)))).map((b) => b.service_id))
  return {
    now: sum(compared.map((c) => c.now)),
    before: sum(compared.map((c) => c.before)),
    up: diff(sorted[0]) >= 1 ? sorted[0] : null,
    down: diff(sorted.at(-1)!) <= -1 ? sorted.at(-1)! : null,
    skipped: services.filter((s) => billed.has(s.id) && !both.has(s.id)),
  }
}

// --- years laid over each other ---------------------------------------------------------
/** Monthly totals of the wanted years, up to the last month with all its bills.
 *  `years`: all that could be picked. `end`: how many months every wanted year has, so totals are over the same ones.
 *  `missing`: services some of the wanted years have no bills for. */
export function overlayYears(data: Overview, services: Service[], wanted: number[]) {
  const complete = lastMonths(data, services)?.complete ?? ""
  const ids = new Set(services.map((s) => s.id))
  const bills = data.bills.filter((b) => ids.has(b.service_id) && b.month <= complete)
  const yearOf = (b: Bill) => Number(b.month.slice(0, 4))
  const years = [...new Set(bills.map(yearOf))].sort((a, b) => b - a)
  const shown = years.filter((y) => wanted.includes(y))
  const months = new Map(shown.map((y) => {
    const row: (number | null)[] = Array(12).fill(null)
    for (const b of bills) if (yearOf(b) === y) row[Number(b.month.slice(5)) - 1] = sum([row[Number(b.month.slice(5)) - 1] ?? 0, b.amount])
    return [y, row]
  }))
  const missing = services.flatMap((s) => {
    const has = new Set(bills.filter((b) => b.service_id === s.id).map(yearOf))
    const without = shown.filter((y) => !has.has(y))
    return without.length && without.length < shown.length ? [{ name: s.name, years: without }] : []
  })
  return { years, end: shown.includes(Number(complete.slice(0, 4))) ? Number(complete.slice(5)) : 12, months, missing }
}

// --- more use, or higher prices? ---------------------------------------------------------
/** What was used for each bill, by the month of the bill, which can come after the month of use. */
export const usageByBill = (data: Overview, service: Service) =>
  new Map((service.unit ? (data.metered[service.id]?.usage ?? []) : []).map((u) => [addMonths(u.month, service.lag), u]))

/** How many units a price is quoted for: water is priced per 1,000 gal, since one costs a fraction of a cent. */
export const pricedPer = (data: Overview, service: Service) =>
  data.plans.filter((p) => p.service_id === service.id).at(-1)?.per ?? (/^(gal|l|liters?|litres?)$/i.test(service.unit) ? 1000 : 1)

/** What a price is per: "kWh", "therm" or "1,000 gal" */
export function priceUnit(data: Overview, service: Service): string {
  const per = pricedPer(data, service)
  return per === 1 ? service.unit.replace(/([a-z]{3,})s$/, "$1") : `${formatNumber(per)} ${service.unit}`
}

export type Explained = {
  service: Service
  /** How many months both years have a bill and its usage for. Everything here is about those. */
  months: number
  now: { cost: number; used: number }
  before: { cost: number; used: number }
  /** The two add up to the difference in cost */
  fromUsage: number
  fromPrice: number
  /** Worked out with the earlier year's rates, so fees and tiers are told apart; else with its average price */
  byRates: boolean
  /** Some usage was itself worked out from bills */
  estimated: boolean
}

/** Splits the difference between two years, over their months up to `last` (1 to 12). Null when no month has usage in both. */
export function explainChange(data: Overview, service: Service, year: number, before: number, last: number): Explained | null {
  const bills = new Map(data.bills.filter((b) => b.service_id === service.id).map((b) => [b.month, b.amount]))
  const usage = usageByBill(data, service)
  const plans = data.plans.filter((p) => p.service_id === service.id)
  const pairs = Array.from({ length: last }, (_, i) => `-${String(i + 1).padStart(2, "0")}`).flatMap((m) => {
    const [a, b] = [bills.get(year + m), bills.get(before + m)]
    const [ua, ub] = [usage.get(year + m), usage.get(before + m)]
    return a != null && b != null && ua && ub ? [{ a, b, ua, ub, plan: planFor(plans, ub.month) }] : []
  })
  const now = { cost: sum(pairs.map((p) => p.a)), used: sum(pairs.map((p) => p.ua.amount)) }
  const then = { cost: sum(pairs.map((p) => p.b)), used: sum(pairs.map((p) => p.ub.amount)) }
  if (!now.used || !then.used) return null
  const byRates = pairs.every((p) => p.plan)
  const fromUsage = byRates
    ? sum(pairs.map((p) => costOf(p.plan!, p.ua.amount) - costOf(p.plan!, p.ub.amount)))
    : sum([(now.used - then.used) * (then.cost / then.used)])
  return {
    service, months: pairs.length, now, before: then, fromUsage, byRates,
    fromPrice: sum([now.cost - then.cost - fromUsage]),
    estimated: pairs.some((p) => p.ua.estimated || p.ub.estimated),
  }
}
