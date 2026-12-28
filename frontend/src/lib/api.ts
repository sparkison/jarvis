export const KINDS = ["water", "gas", "trash", "electricity", "internet", "groceries", "insurance", "other"] as const
export type Kind = (typeof KINDS)[number]

/** A town, for the weather */
export type Place = { name: string; region: string; country_code: string; latitude: number; longitude: number }
export type Household = { id: number; name: string; description: string; currency: string; place: Place | null }
export type Weather = {
  temperature: number
  /** WMO weather code */
  code: number
  is_day: boolean
  /** Today and the days after */
  days: { date: string; code: number; high: number; low: number }[]
  wet_unit: "in" | "mm"
  /** Rain and melted snow in the last 7 days, and expected in 3 days from today */
  wet_past: number
  wet_ahead: number
}
export type Service = {
  id: number
  name: string
  kind: Kind
  provider: string
  /** What usage is counted in; "" when there's nothing to count */
  unit: string
  /** Months from using it to the bill */
  lag: number
  utility: boolean
  active: boolean
}
export type Bill = {
  id: number
  service_id: number
  month: string
  amount: number
  note: string
  source: "sheet" | "manual" | "scan"
  file: string | null
}
export type Fee = { name: string; amount: number }
export type Tier = { up_to: number | null; rate: number }
export type Plan = {
  id: number
  service_id: number
  name: string
  starts: string
  per: number
  fees: Fee[]
  tiers: Tier[]
}
export type Reading = {
  id: number
  service_id: number
  date: string
  value: number
  cycle_start: boolean
}
export type UsageMonth = {
  month: string
  amount: number
  /** Worked out from the bill */
  estimated: boolean
  bill: number | null
  /** What the rates say it should have cost */
  expected: number | null
}
export type CurrentCycle = {
  start: string
  as_of: string
  days: number
  length: number
  used: number
  stale: boolean
  /** The start is worked out from earlier billing dates */
  start_estimated: boolean
  per_day: number | null
  projected: number | null
  cost: number | null
  projected_cost: number | null
  tier: number | null
  next_tier_in: number | null
  next_rate: number | null
}
export type Metered = {
  usage: UsageMonth[]
  cycles: { start: string; end: string; days: number; used: number }[]
  current: CurrentCycle | null
}
export type Overview = {
  today: string
  household: Household
  currency: string
  services: Service[]
  bills: Bill[]
  plans: Plan[]
  readings: Reading[]
  daily: { service_id: number; date: string; amount: number }[]
  notes: Record<string, string>
  metered: Record<string, Metered>
}
export type SheetImport = {
  household_id: number
  bills: number
  usage: number
  readings: number
  plans: number
  /** Bills where the sheet has another amount; the one here was kept */
  kept: { service: string; month: string; amount: number; sheet: number }[]
}

export type Draft = {
  service_id: number | null
  amount: number | null
  month: string | null
  period_start: string | null
  period_end: string | null
  usage: number | null
  unit: string | null
  lines: { name: string; kind: "usage" | "tax" | "fixed" | "credit"; unit: string; amount: number; quantity?: number; rate?: number; percent?: number }[]
  /** What a unit costs with everything that follows usage, and the rest; null when the bill doesn't itemise it */
  rates: { unit: string; per_unit: number; fixed: number; credit: number } | null
}
export type AuthStatus = { required: boolean; authenticated: boolean; private: boolean }
export type BillIn = {
  service_id: number
  month: string
  amount: number
  usage: number | null
  note: string
  source: "manual" | "scan"
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } })
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`
    try {
      const { detail } = await res.json()
      if (typeof detail === "string") message = detail
      // validation errors: a list of {msg}
      else if (Array.isArray(detail) && detail[0]?.msg) message = String(detail[0].msg).replace(/^Value error, /, "")
    } catch {
      /* not JSON */
    }
    throw new Error(message)
  }
  return res.json()
}

const send = <T = unknown>(method: string, path: string, body?: unknown) =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })

export const api = {
  overview: (household: number | null) => request<Overview>(household ? `/api/overview?household=${household}` : "/api/overview"),
  saveNote: (household: number, month: string, text: string) => send("PUT", `/api/households/${household}/notes/${month}`, { text }),

  households: () => request<Household[]>("/api/households"),
  saveHousehold: async ({ id, ...h }: Omit<Household, "id"> & { id?: number }) =>
    id ? (await send("PUT", `/api/households/${id}`, h), id) : (await send<{ id: number }>("POST", "/api/households", h)).id,
  deleteHousehold: (id: number) => send("DELETE", `/api/households/${id}`),
  places: (q: string) => request<Place[]>(`/api/places?${new URLSearchParams({ q })}`),
  weather: (household: number) => request<Weather>(`/api/households/${household}/weather`),

  saveService: (household: number, { id, ...s }: Omit<Service, "id"> & { id?: number }) =>
    id ? send("PUT", `/api/services/${id}`, s) : send("POST", `/api/households/${household}/services`, s),
  deleteService: (id: number) => send("DELETE", `/api/services/${id}`),

  saveBill: async (id: number | null, bill: BillIn) =>
    id ? (await send("PUT", `/api/bills/${id}`, bill), id) : (await send<{ id: number }>("POST", "/api/bills", bill)).id,
  deleteBill: (id: number) => send("DELETE", `/api/bills/${id}`),
  attach: (id: number, file: Blob) =>
    request(`/api/bills/${id}/file`, { method: "PUT", body: file, headers: { "Content-Type": "application/octet-stream" } }),
  scanPdf: (household: number, file: Blob) =>
    request<Draft>(`/api/households/${household}/scan/pdf`, { method: "POST", body: file, headers: { "Content-Type": "application/pdf" } }),
  repeatBill: (b: { service_id: number; after: string; through: string; amount: number }) => send<{ added: number }>("POST", "/api/bills/repeat", b),
  scanText: (household: number, text: string) => send<Draft>("POST", `/api/households/${household}/scan/text`, { text }),

  savePlan: ({ id, ...p }: Omit<Plan, "id"> & { id?: number }) =>
    id ? send("PUT", `/api/plans/${id}`, p) : send("POST", "/api/plans", p),
  deletePlan: (id: number) => send("DELETE", `/api/plans/${id}`),

  addReading: (r: Omit<Reading, "id">) => send("POST", "/api/readings", r),
  deleteReading: (id: number) => send("DELETE", `/api/readings/${id}`),
  importMeter: (service_id: number, text: string) =>
    send<{ days: number; total: number; column: string }>("POST", "/api/meter", { service_id, text }),

  sheets: (household: number) => request<{ urls: string[] }>(`/api/households/${household}/sheets`),
  importSheets: (into: { household_id: number } | { new_household: string }, urls: string[]) =>
    send<SheetImport>("POST", "/api/sheets", { ...into, urls }),

  auth: () => request<AuthStatus>("/api/auth"),
  unlock: (password: string) => send<AuthStatus>("POST", "/api/auth/login", { password }),
  lock: () => send<AuthStatus>("POST", "/api/auth/logout"),
}
