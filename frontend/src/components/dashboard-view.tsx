import { CalendarDays, CircleAlert, Droplets, Gauge, Info, Scale, TrendingUp, Wallet } from "lucide-react"
import { useMemo, useState } from "react"

import type { BillTarget } from "@/components/bill-dialog"
import { CostChart, YearsChart } from "@/components/charts"
import { KindIcon } from "@/components/kind-icon"
import { Stat } from "@/components/stat"
import { WeatherLine } from "@/components/weather-line"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { YearSelect } from "@/components/year-select"
import type { Overview } from "@/lib/api"
import { type Against, againstYear, compareYears, explainChange, lastMonths, monthsUpTo, sum, totalsByMonth } from "@/lib/costs"
import { formatChange, formatDay, formatMoney, formatMonth, formatSigned, formatUsage, monthName } from "@/lib/format"

export function DashboardView({
  data,
  onAdd,
  onNavigate,
}: {
  data: Overview
  onAdd: (t: BillTarget) => void
  onNavigate: (tab: "bills" | "usage" | "settings") => void
}) {
  const [scope, setScope] = useState<"utilities" | "all">("utilities")
  // null follows the bills: the newest year, against the one before it
  const [pickedYear, setPickedYear] = useState<number | null>(null)
  const [pickedBase, setPickedBase] = useState<number | null>(null)
  const { currency } = data
  const view = useMemo(() => {
    const services = data.services.filter((s) => scope === "all" || s.utility)
    const ids = new Set(services.map((s) => s.id))
    const bills = data.bills.filter((b) => ids.has(b.service_id))
    const progress = lastMonths(data, services)
    if (!progress) return null
    const { latest, complete, problems } = progress
    const newest = Number(latest.slice(0, 4))
    const pickable = [...new Set(bills.filter((b) => b.month <= latest).map((b) => Number(b.month.slice(0, 4))))].sort((a, b) => b - a)
    const year = pickedYear && pickable.includes(pickedYear) ? pickedYear : newest
    const past = year < newest
    const bases = pickable.filter((y) => y < year)
    const base = pickedBase && bases.includes(pickedBase) ? pickedBase : (bases[0] ?? year - 1)
    const all = new Map(totalsByMonth(bills, services, monthsUpTo(`${newest}-12`, (newest - pickable.at(-1)! + 1) * 12)).map((r) => [r.month, r.total]))
    const recent = totalsByMonth(bills, services, monthsUpTo(past ? `${year}-12` : latest, 12))
    const waiting = progress.waiting.map((s) => s.name.toLowerCase())
    const average = totalsByMonth(bills, services, monthsUpTo(past ? `${year}-12` : complete, 12)).filter((r) => r.total && r.month <= complete)
    return {
      latest, year, past, base, bases, pickable, recent, problems, waiting, complete,
      average: average.length ? sum(average.map((r) => r.total)) / average.length : null,
      averaged: average.length,
      highest: [...average].sort((a, b) => b.total - a.total)[0],
      comparison: compareYears(bills, services, year, latest, base),
      against: againstYear(bills, services, year, latest, base),
      years: [year, ...(bases.length ? [base] : []), ...bases.slice(0, 4).filter((y) => y !== base)].map((y) => ({
        year: y,
        months: monthsUpTo(`${y}-12`, 12).map((m) => (m <= complete && all.get(m)) || null),
      })),
    }
  }, [data, scope, pickedYear, pickedBase])

  const scopeTabs = (
    <Tabs value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
      <TabsList aria-label="Which costs to include">
        <TabsTrigger value="utilities">Utilities</TabsTrigger>
        <TabsTrigger value="all">Everything</TabsTrigger>
      </TabsList>
    </Tabs>
  )

  if (!view)
    return (
      <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed p-12 text-center">
        {data.bills.length > 0 && scopeTabs}
        <img src="/favicon.svg" alt="" className="size-14" />
        <div>
          <div className="text-lg font-medium">No bills yet</div>
          <p className="text-sm text-muted-foreground">Import your history from Google Sheets, or start with your latest bill.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={() => onNavigate("settings")}>Import a sheet</Button>
          <Button variant="outline" onClick={() => onAdd({ scan: true })}>
            Add a bill
          </Button>
        </div>
      </div>
    )

  const { latest, year, past, base, bases, recent, comparison, against, problems, waiting } = view
  const now = sum(comparison.map((c) => c.now))
  const lastMonth = recent.at(-1)!
  const water = data.services.find((s) => s.active && data.metered[s.id]?.current && data.plans.some((p) => p.service_id === s.id))
  const cycle = water && data.metered[water.id].current

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{data.household.name}</h1>
          <p className="text-sm text-muted-foreground">{data.household.description || "What the house costs"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <YearSelect
            label="Year to show"
            years={view.pickable}
            value={year}
            onChange={(y) => {
              setPickedYear(y === view.pickable[0] ? null : y)
              setPickedBase(null)
            }}
          />
          {bases.length > 0 && (
            <>
              <span className="text-sm text-muted-foreground">against</span>
              <YearSelect label="Year to compare with" years={bases} value={base} onChange={(y) => setPickedBase(y === bases[0] ? null : y)} />
            </>
          )}
          {scopeTabs}
        </div>
      </div>
      <WeatherLine household={data.household} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {past ? (
          <PastYearStats view={view} currency={currency} included={scope === "all" ? "All services" : "Utilities only"} />
        ) : (
          <>
            <Stat
              icon={CalendarDays}
              label={formatMonth(latest, "long")}
              value={formatMoney(lastMonth.total, currency)}
              detail={waiting.length ? `So far. Waiting for ${waiting.join(", ")}` : "All bills in"}
            />
            <Stat
              icon={Wallet}
              label={`${year} so far`}
              value={formatMoney(now, currency, false)}
              detail={against ? `${formatChange(against.now, against.before)} on the same bills in ${base}` : "No earlier year to compare"}
            />
            <Stat
              icon={TrendingUp}
              label="Average month"
              value={formatMoney(view.average, currency, false)}
              detail={`12 months to ${formatMonth(view.complete)}`}
            />
            {water && cycle && !cycle.stale ? (
              <Stat
                icon={Droplets}
                label={`Next ${water.name.toLowerCase()} bill`}
                value={cycle.projected_cost != null ? `~${formatMoney(cycle.projected_cost, currency, false)}` : formatMoney(cycle.cost, currency)}
                detail={`${formatUsage(cycle.used, water.unit)} since ${cycle.start_estimated ? "about " : ""}${formatDay(cycle.start)}`}
                onClick={() => onNavigate("usage")}
              />
            ) : (
              <Stat
                icon={Gauge}
                label="Next water bill"
                value="—"
                detail={cycle ? `Last reading ${formatDay(cycle.as_of)}. Add a new one` : "Add a meter reading to predict it"}
                onClick={() => onNavigate("usage")}
              />
            )}
          </>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Monthly cost</CardTitle>
            <CardDescription>
              {formatMonth(recent[0].month)} to {formatMonth(recent.at(-1)!.month)}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CostChart rows={recent} currency={currency} notes={data.notes} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Worth a look</CardTitle>
            {past && <CardDescription>About your latest bills, not {year}</CardDescription>}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {problems.length === 0 && <p className="text-muted-foreground">Nothing unusual, and no bills missing.</p>}
            {problems.map((p) => (
              <div key={p.id} className="flex gap-3">
                {p.tone === "warn" ? (
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Warning" />
                ) : (
                  <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <div className="min-w-0">
                  <div className="font-medium">{p.title}</div>
                  <p className="text-muted-foreground">{p.detail}</p>
                  {p.missing && (
                    <Button variant="link" size="sm" className="h-auto p-0 text-foreground underline" onClick={() => onAdd({ serviceId: p.service.id, month: p.missing![0] })}>
                      Add {formatMonth(p.missing[0])}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Year over year</CardTitle>
            <CardDescription>
              Total per month{!past && waiting.length > 0 && `. ${monthName(latest, "long")} joins when its bills are in`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <YearsChart years={view.years} currency={currency} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {bases.length ? `${year} against ${base}` : year}
            </CardTitle>
            <CardDescription>Each service up to its latest bill, and the same months in {base}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Service</TableHead>
                  <TableHead className="text-right">{year}</TableHead>
                  <TableHead className="text-right">{base}</TableHead>
                  <TableHead className="text-right">Change</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {comparison.map((c) => {
                  const why = c.through && explainChange(data, c.service, year, base, Number(c.through.slice(5)))
                  return (
                    <TableRow key={c.service.id}>
                      <TableCell>
                        <span className="flex items-center gap-2">
                          <KindIcon kind={c.service.kind} /> {c.service.name}
                        </span>
                        {c.from && <span className="block pl-6 text-xs text-muted-foreground">Since {monthName(c.from, "long")}, when it began in {base}</span>}
                        {why && (
                          <span className="block pl-6 text-xs text-muted-foreground">
                            {c.service.unit} {formatChange(why.now.used, why.before.used)}, price{" "}
                            {formatChange(why.now.cost / why.now.used, why.before.cost / why.before.used)}
                            {why.months < Number(c.through!.slice(5)) && ` (${why.months} mo.)`}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatMoney(c.now, currency)}</TableCell>
                      <TableCell className="text-right text-muted-foreground tabular-nums">{formatMoney(c.before, currency)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatChange(c.now, c.before) ?? "new"}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell>{against?.skipped.length ? "Billed in both" : "Total"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(against?.now ?? now, currency)}</TableCell>
                  <TableCell className="text-right tabular-nums">{against ? formatMoney(against.before, currency) : ""}</TableCell>
                  <TableCell className="text-right tabular-nums">{against ? formatChange(against.now, against.before) : ""}</TableCell>
                </TableRow>
              </TableFooter>
            </Table>
            {!!against?.skipped.length && (
              <p className="pt-3 text-xs text-muted-foreground">
                Not in the total, because only one of the two years has bills: {against.skipped.map((s) => s.name).join(", ")}.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

type PastYear = {
  year: number
  base: number
  recent: { total: number }[]
  average: number | null
  averaged: number
  highest?: { month: string; total: number }
  against: Against | null
}

/** A year that's over: what it came to, instead of what's happening now. */
function PastYearStats({ view, currency, included }: { view: PastYear; currency: string; included: string }) {
  const { year, base, against, highest } = view
  return (
    <>
      <Stat icon={Wallet} label={`${year} total`} value={formatMoney(sum(view.recent.map((r) => r.total)), currency, false)} detail={included} />
      <Stat
        icon={Scale}
        label={`Against ${base}`}
        value={against ? formatSigned(against.now - against.before, currency) : "—"}
        detail={against ? `${formatChange(against.now, against.before)} on the same bills` : "No earlier year to compare"}
      />
      <Stat
        icon={TrendingUp}
        label="Average month"
        value={formatMoney(view.average, currency, false)}
        detail={view.averaged === 12 ? `All of ${year}` : `${view.averaged} months with bills`}
      />
      <Stat
        icon={CalendarDays}
        label="Highest month"
        value={highest ? formatMoney(highest.total, currency, false) : "—"}
        detail={highest ? formatMonth(highest.month, "long") : "No bills"}
      />
    </>
  )
}
