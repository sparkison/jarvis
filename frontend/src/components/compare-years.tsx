import { useState } from "react"

import { type OverlayYear, OverlayChart } from "@/components/charts"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { Overview } from "@/lib/api"
import { overlayYears, sum } from "@/lib/costs"
import { formatChange, formatMoney, monthName } from "@/lib/format"
import { cn } from "@/lib/utils"

const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`)

/** The chosen year with up to three others laid over it. More lines than that can't all be told apart by color. */
export function CompareYears({ data, year }: { data: Overview; year: number }) {
  const [scope, setScope] = useState("utilities")
  // each overlay keeps its place, and so its color, while others come and go
  const [picked, setPicked] = useState<(number | null)[] | null>(null)
  const places = picked ?? [year - 1, null, null]

  const services = data.services.filter((s) => (scope === "all" ? true : scope === "utilities" ? s.utility : String(s.id) === scope))
  const { years, end, months, missing } = overlayYears(data, services, [year, ...places.filter((y) => y !== null && y !== year)] as number[])
  const others = years.filter((y) => y !== year)
  const shown: OverlayYear[] = [year, ...places].flatMap((y, i) => {
    const row = y !== null && (i === 0 || y !== year) ? months.get(y) : undefined
    return y !== null && row ? [{ year: y, months: row, color: `var(--compare-${i + 1})` }] : []
  })
  const totals = shown.map((y) => sum(y.months.slice(0, end).map((v) => v ?? 0)))
  const base = shown[0]?.year === year ? totals[0] : null
  // a year without bills, or the one that's compared, doesn't use up its place
  const isFree = (y: number | null) => y === null || !others.includes(y)
  const full = !places.some(isFree)

  const toggle = (y: number) => {
    const at = places.indexOf(y)
    if (at >= 0) return setPicked(places.map((p, i) => (i === at ? null : p)))
    const free = places.findIndex(isFree)
    if (free >= 0) setPicked(places.map((p, i) => (i === free ? y : p)))
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{year} next to other years</CardTitle>
        <CardDescription>
          Cost per month{end < 12 && `. Totals run from January to ${monthName(MONTHS[end - 1], "long")}, the last month with all its bills`}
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
            <OverlayChart years={shown} currency={data.currency} />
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
                        {formatMoney(y.months[i], data.currency)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell className="sticky left-0 bg-card">{end < 12 ? `Jan to ${monthName(MONTHS[end - 1])}` : "Total"}</TableCell>
                  {totals.map((t, i) => (
                    <TableCell key={shown[i].year} className="text-right tabular-nums">
                      {formatMoney(t, data.currency)}
                    </TableCell>
                  ))}
                </TableRow>
                {base !== null && shown.length > 1 && (
                  <TableRow className="font-normal text-muted-foreground">
                    <TableCell className="sticky left-0 bg-card">{year} is</TableCell>
                    {totals.map((t, i) => (
                      <TableCell key={shown[i].year} className="text-right tabular-nums">
                        {i > 0 && (formatChange(base, t) ?? "—")}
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
  )
}

function Swatch({ color, label, pressed }: { color?: string; label: number; pressed: boolean }) {
  return (
    <span className={cn("flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs tabular-nums", pressed ? "bg-accent font-medium" : "text-muted-foreground hover:bg-muted")}>
      <span className={cn("size-2.5 rounded-[3px]", !color && "border border-muted-foreground/50")} style={{ background: color }} aria-hidden /> {label}
    </span>
  )
}
