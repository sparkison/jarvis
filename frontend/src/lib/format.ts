export function formatMoney(value: number | null | undefined, currency = "$", cents = true): string {
  if (value == null) return "—"
  const digits = cents ? 2 : 0
  const text = Math.abs(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return `${value < 0 ? "−" : ""}${currency}${text}`
}

export function formatNumber(value: number | null | undefined, digits = 0): string {
  return value == null ? "—" : value.toLocaleString(undefined, { maximumFractionDigits: digits })
}

export function formatUsage(value: number | null | undefined, unit: string): string {
  return value == null ? "—" : `${formatNumber(value, value < 100 ? 1 : 0)} ${unit}`
}

/** A price per unit, with the extra digits that something like $0.147 per kWh needs */
export const formatPrice = (value: number | null | undefined, currency = "$") =>
  value == null ? "—" : value < 1 ? `${currency}${value.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 })}` : formatMoney(value, currency)

/** "+$12", "−$4", "$0" */
export const formatSigned = (value: number, currency = "$") => `${Math.round(value) > 0 ? "+" : ""}${formatMoney(Math.round(value) || 0, currency, false)}`

/** "+12%", "−4%", or null when there's nothing to compare with */
export function formatChange(now: number, before: number): string | null {
  if (!before) return null
  const pct = Math.round((now / before - 1) * 100)
  return pct === 0 ? "no change" : `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`
}

// Dates are handled as local ones: new Date("2026-01-01") would be the evening before in the Americas
const toDate = (iso: string) => {
  const [y, m, d = 1] = iso.split("-").map(Number)
  return new Date(y, m - 1, d)
}
export const formatMonth = (month: string, style: "short" | "long" = "short") =>
  toDate(month).toLocaleDateString(undefined, { month: style, year: "numeric" })
export const monthName = (month: string, style: "short" | "long" = "short") =>
  toDate(month).toLocaleDateString(undefined, { month: style })
export const formatDay = (date: string) =>
  toDate(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
export const formatShortDay = (date: string) =>
  toDate(date).toLocaleDateString(undefined, { month: "short", day: "numeric" })

/** "2026-12-28", in this browser's time zone */
export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

/** 0 for Sunday, 1 for Monday: whatever is usual where this browser is from */
export function firstWeekday(): number {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7) % 7
}
