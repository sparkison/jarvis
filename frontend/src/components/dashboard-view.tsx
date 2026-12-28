import { CalendarDays, CircleAlert, Droplets, Gauge, Info, type LucideIcon, TrendingUp, Wallet } from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"

import type { BillTarget } from "@/components/bill-dialog"
import { CostChart, YearsChart } from "@/components/charts"
import { KindIcon } from "@/components/kind-icon"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { Overview } from "@/lib/api"
import { addMonths, compareYears, insights, monthsUpTo, sum, totalsByMonth } from "@/lib/costs"
import { formatChange, formatDay, formatMoney, formatMonth, formatUsage, monthName } from "@/lib/format"
import { cn } from "@/lib/utils"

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
  const { currency } = data
  const view = useMemo(() => {
    const services = data.services.filter((s) => scope === "all" || s.utility)
    const ids = new Set(services.map((s) => s.id))
    const bills = data.bills.filter((b) => ids.has(b.service_id))
    const latest = bills.map((b) => b.month).filter((m) => m <= data.today.slice(0, 7)).sort().at(-1)
    if (!latest) return null
    const year = Number(latest.slice(0, 4))
    const first = Number(bills[0].month.slice(0, 4))
    const all = new Map(totalsByMonth(bills, services, monthsUpTo(latest, (year - first + 1) * 12)).map((r) => [r.month, r.total]))
    const recent = totalsByMonth(bills, services, monthsUpTo(latest, 12))
    const problems = insights({ ...data, services })
    const waiting = problems.filter((p) => p.missing?.includes(latest)).map((p) => p.service.name.toLowerCase())
    // a month still waiting for bills would pull averages and trends down
    const complete = waiting.length ? addMonths(latest, -1) : latest
    const average = totalsByMonth(bills, services, monthsUpTo(complete, 12)).filter((r) => r.total)
    return {
      latest, year, recent, problems, waiting, complete,
      average: average.length ? sum(average.map((r) => r.total)) / average.length : null,
      comparison: compareYears(bills, services, year, latest),
      years: Array.from({ length: Math.min(5, year - first + 1) }, (_, i) => ({
        year: year - i,
        months: monthsUpTo(`${year - i}-12`, 12).map((m) => (m <= complete && all.get(m)) || null),
      })),
    }
  }, [data, scope])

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

  const { latest, year, recent, comparison, problems, waiting } = view
  const now = sum(comparison.map((c) => c.now))
  const before = sum(comparison.map((c) => c.before))
  const lastMonth = recent.at(-1)!
  const water = data.services.find((s) => s.active && data.metered[s.id]?.current && data.plans.some((p) => p.service_id === s.id))
  const cycle = water && data.metered[water.id].current

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">What the house costs</h1>
        {scopeTabs}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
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
          detail={before ? `${formatChange(now, before)} on the same bills in ${year - 1}` : "No earlier year to compare"}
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
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Monthly cost</CardTitle>
            <CardDescription>
              {formatMonth(recent[0].month)} to {formatMonth(latest)}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CostChart rows={recent} currency={currency} notes={data.notes} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Worth a look</CardTitle>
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
              Total per month{waiting.length > 0 && `. ${monthName(latest, "long")} joins when its bills are in`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <YearsChart years={view.years} currency={currency} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {year} against {year - 1}
            </CardTitle>
            <CardDescription>Each service up to its latest bill, and the same months last year</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Service</TableHead>
                  <TableHead className="text-right">{year}</TableHead>
                  <TableHead className="text-right">{year - 1}</TableHead>
                  <TableHead className="text-right">Change</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {comparison.map((c) => (
                  <TableRow key={c.service.id}>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <KindIcon kind={c.service.kind} /> {c.service.name}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(c.now, currency)}</TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums">{formatMoney(c.before, currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatChange(c.now, c.before) ?? "new"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(now, currency)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(before, currency)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatChange(now, before) ?? ""}</TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function Stat({ icon: Icon, label, value, detail, onClick }: { icon: LucideIcon; label: string; value: string; detail: ReactNode; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div"
  return (
    <Tag
      type={onClick && "button"}
      onClick={onClick}
      className={cn(
        "flex flex-col gap-2 rounded-xl bg-card p-4 text-left ring-1 ring-foreground/10 outline-none",
        onClick && "transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      <span className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
        <Icon className="size-4 shrink-0" /> {label}
      </span>
      <span className="text-2xl font-semibold">{value}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </Tag>
  )
}
