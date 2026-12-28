import { useState } from "react"

import { DifferenceChart, type OverlayYear, OverlayChart } from "@/components/charts"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { WhyItChanged } from "@/components/why-it-changed"
import type { Overview } from "@/lib/api"
import { overlayYears, pricedPer, priceUnit, sum, usageByBill } from "@/lib/costs"
import { formatChange, formatMoney, formatNumber, formatPrice, monthName } from "@/lib/format"
import { cn } from "@/lib/utils"

const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`)

/** The chosen year with up to three others laid over it. More lines than that can't all be told apart by color. */
export function CompareYears({ data, year }: { data: Overview; year: number }) {
  const [scope, setScope] = useState("utilities")
  const [measure, setMeasure] = useState<"cost" | "usage" | "price">("cost")
  // each overlay keeps its place, and so its color, while others come and go
  const [picked, setPicked] = useState<(number | null)[] | null>(null)
  const places = picked ?? [year - 1, null, null]

  const services = data.services.filter((s) => (scope === "all" ? true : scope === "utilities" ? s.utility : String(s.id) === scope))
  const { years, end, months, missing } = overlayYears(data, services, [year, ...places.filter((y) => y !== null && y !== year)] as number[])
  const others = years.filter((y) => y !== year)
  const costs: OverlayYear[] = [year, ...places].flatMap((y, i) => {
    const row = y !== null && (i === 0 || y !== year) ? months.get(y) : undefined
    return y !== null && row ? [{ year: y, months: row, color: `var(--compare-${i + 1})` }] : []
  })
  // usage only means something for one service: kWh and gallons don't add up
  const counted = services.length === 1 && scope === String(services[0].id) && services[0].unit ? services[0] : null
  const used = counted && usageByBill(data, counted)
  const view = used?.size ? measure : "cost"
  const per = counted ? pricedPer(data, counted) : 1
  const usedIn = (y: number, i: number) => used?.get(`${y}-${String(i + 1).padStart(2, "0")}`)?.amount
  const price = (cost: number, amount: number) => (cost / amount) * per
  const shown = view === "cost" ? costs : costs.map((y) => ({
    ...y,
    months: y.months.map((cost, i) => {
      const amount = usedIn(y.year, i)
      if (cost == null || amount == null) return null
      return view === "usage" ? amount : amount ? price(cost, amount) : null
    }),
  }))
  // not every bill has its usage, so those totals are over the months that all years have it for
  const common = MONTHS.map((_, i) => i).filter((i) => i < end && (view === "cost" || shown.every((y) => y.months[i] != null)))
  const totals = costs.map((y) => {
    const cost = sum(common.map((i) => y.months[i] ?? 0))
    const amount = sum(common.map((i) => usedIn(y.year, i) ?? 0))
    return view === "cost" ? cost : !common.length ? null : view === "usage" ? amount : amount ? price(cost, amount) : null
  })
  const format = (v: number | null) =>
    v == null ? "—" : view === "cost" ? formatMoney(v, data.currency) : view === "usage" ? formatNumber(v, v < 100 ? 1 : 0) : formatPrice(v, data.currency)
  const unit = counted && priceUnit(data, counted)
  const through = end < 12 ? `Jan to ${monthName(MONTHS[end - 1])}` : null
  const base = shown[0]?.year === year ? totals[0] : null
  // a year without bills, or the one that's compared, doesn't use up its place
  const withUnit = (v: number) => (view === "usage" ? `${format(v)} ${counted!.unit}` : format(v))
  // only worth drawing when some month can be set against another year's
  const differs = shown[0]?.year === year && shown.slice(1).some((y) => y.months.some((v, i) => i < end && v != null && shown[0].months[i] != null))
  const isFree = (y: number | null) => y === null || !others.includes(y)
  const full = !places.some(isFree)

  const toggle = (y: number) => {
    const at = places.indexOf(y)
    if (at >= 0) return setPicked(places.map((p, i) => (i === at ? null : p)))
    const free = places.findIndex(isFree)
    if (free >= 0) setPicked(places.map((p, i) => (i === free ? y : p)))
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{year} next to other years</CardTitle>
          <CardDescription>
            {view === "cost" ? "Cost" : view === "usage" ? `Usage in ${counted!.unit}` : `Price per ${unit}, fees included,`} per month{end < 12 && `. Totals run from January to ${monthName(MONTHS[end - 1], "long")}, the last month with all its bills`}
          </CardDescription>
          <CardAction>
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger aria-label="Bills to compare" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="utilities">Utilities</SelectItem>
                <SelectItem value="all">Everything</SelectItem>
                {data.services
                  .filter((s) => data.bills.some((b) => b.service_id === s.id))
                  .map((s) => (
                    <SelectItem key={s.id} value={String(s.id)}>
                      {s.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div role="group" aria-label="Years to lay over it" className="flex flex-wrap items-center gap-1.5">
            <Swatch color="var(--compare-1)" label={year} pressed />
            {others.map((y) => {
              const at = places.indexOf(y)
              return (
                <button
                  key={y}
                  type="button"
                  aria-pressed={at >= 0}
                  disabled={at < 0 && full}
                  title={at < 0 && full ? "Take a year away first: up to three fit" : undefined}
                  onClick={() => toggle(y)}
                  className="rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Swatch color={at >= 0 ? `var(--compare-${at + 2})` : undefined} label={y} pressed={at >= 0} />
                </button>
              )
            })}
          </div>

          {shown.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">No finished months to compare in {year}.</p>
          ) : (
            <>
              {counted && !!used?.size && (
                <Tabs value={view} onValueChange={(v) => setMeasure(v as typeof measure)}>
                  <TabsList aria-label="What to compare">
                    <TabsTrigger value="cost">Cost</TabsTrigger>
                    <TabsTrigger value="usage">Usage</TabsTrigger>
                    <TabsTrigger value="price">Price per {unit}</TabsTrigger>
                  </TabsList>
                </Tabs>
              )}
              <OverlayChart
                years={shown}
                bridge={view === "cost"}
                format={withUnit}
                axis={view === "usage" ? undefined : (v) => `${data.currency}${formatNumber(v, view === "price" ? 2 : 0)}`}
              />
              {differs && (
                <section aria-label={`Difference in ${view} per month`} className="flex flex-col gap-2">
                  <div>
                    <h3 className="font-medium">The difference each month</h3>
                    <p className="text-sm text-muted-foreground">
                      Above the line, {year} {view === "cost" ? "cost more" : view === "usage" ? `used more ${counted!.name.toLowerCase()}` : `had a higher price per ${unit}`}. Below it, {view === "price" ? "a lower one" : "less"}.
                    </p>
                  </div>
                  <DifferenceChart
                    years={shown}
                    end={end}
                    format={withUnit}
                    axis={(v) => (view === "usage" ? formatNumber(v, 1) : `${data.currency}${formatNumber(v, view === "price" ? 3 : 0)}`)}
                  />
                </section>
              )}
              {base === null && <p className="text-sm text-muted-foreground">{year} has no finished months here yet.</p>}
              {missing.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Not in every year: {missing.map((g) => `${g.name} (none in ${g.years.join(", ")})`).join("; ")}. Pick one service above for a like-for-like comparison.
                </p>
              )}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="sticky left-0 bg-card">Month</TableHead>
                    {shown.map((y) => (
                      <TableHead key={y.year} className="text-right">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="size-2.5 rounded-[3px]" style={{ background: y.color }} aria-hidden /> {y.year}
                        </span>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {MONTHS.map((m, i) => (
                    <TableRow key={m} className={cn(i >= end && "text-muted-foreground")}>
                      <TableCell className="sticky left-0 bg-card font-medium">{monthName(m)}</TableCell>
                      {shown.map((y) => (
                        <TableCell key={y.year} className="text-right tabular-nums">
                          {format(y.months[i])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="sticky left-0 bg-card">{view !== "cost" && common.length < end ? `Same ${common.length} mo.` : (through ?? (view === "price" ? "Average" : "Total"))}</TableCell>
                    {totals.map((t, i) => (
                      <TableCell key={shown[i].year} className="text-right tabular-nums">
                        {format(t)}
                      </TableCell>
                    ))}
                  </TableRow>
                  {base !== null && shown.length > 1 && (
                    <TableRow className="font-normal text-muted-foreground">
                      <TableCell className="sticky left-0 bg-card">{year} is</TableCell>
                      {totals.map((t, i) => (
                        <TableCell key={shown[i].year} className="text-right tabular-nums">
                          {i > 0 && ((t != null && formatChange(base, t)) || "—")}
                        </TableCell>
                      ))}
                    </TableRow>
                  )}
                </TableFooter>
              </Table>
            </>
          )}
        </CardContent>
      </Card>
      {costs[0]?.year === year && <WhyItChanged data={data} services={services} year={year} others={costs.slice(1).map((y) => y.year)} last={end} />}
    </div>
  )
}

function Swatch({ color, label, pressed }: { color?: string; label: number; pressed: boolean }) {
  return (
    <span className={cn("flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs tabular-nums", pressed ? "bg-accent font-medium" : "text-muted-foreground hover:bg-muted")}>
      <span className={cn("size-2.5 rounded-[3px]", !color && "border border-muted-foreground/50")} style={{ background: color }} aria-hidden /> {label}
    </span>
  )
}
