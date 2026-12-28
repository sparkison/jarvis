import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts"

import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart"
import type { Kind } from "@/lib/api"
import { KINDS } from "@/lib/api"
import { kindsIn, type MonthTotals } from "@/lib/costs"
import { formatChange, formatMoney, formatMonth, formatNumber, monthName } from "@/lib/format"

const KIND_LABELS: Record<Kind, string> = {
  water: "Water",
  gas: "Gas",
  trash: "Trash",
  electricity: "Electricity",
  internet: "Internet",
  groceries: "Groceries",
  insurance: "Insurance",
  other: "Other",
}
const COLORS = Object.fromEntries(
  KINDS.map((k) => [k, { label: KIND_LABELS[k], color: `var(--kind-${k})` }]),
) satisfies ChartConfig

const compact = (v: number) => (v >= 10_000 ? `${Math.round(v / 1000)}K` : v.toLocaleString())
const TICK = { tickLine: false, axisLine: false, tickMargin: 8 } as const

function Tip({ title, rows, note }: { title: string; rows: { label: string; value: string; color?: string }[]; note?: string }) {
  return (
    <div className="min-w-40 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="mb-1 font-medium">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 py-0.5">
          {r.color && <span className="size-2 rounded-[2px]" style={{ background: r.color }} />}
          <span className="text-muted-foreground">{r.label}</span>
          <span className="ml-auto pl-4 font-medium tabular-nums">{r.value}</span>
        </div>
      ))}
      {note && <div className="mt-1 max-w-56 border-t pt-1 text-muted-foreground">{note}</div>}
    </div>
  )
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: i.color }} /> {i.label}
        </span>
      ))}
    </div>
  )
}

export function CostChart({ rows, currency, notes }: { rows: MonthTotals[]; currency: string; notes: Record<string, string> }) {
  const kinds = kindsIn(rows)
  return (
    <>
      <ChartContainer config={COLORS} className="aspect-auto h-64 w-full">
        <BarChart data={rows} margin={{ left: 0, right: 0, top: 8 }} accessibilityLayer>
          <CartesianGrid vertical={false} strokeOpacity={0.6} />
          <XAxis dataKey="month" {...TICK} minTickGap={8} tickFormatter={(m: string) => monthName(m)} />
          <YAxis {...TICK} width={52} tickFormatter={(v: number) => `${currency}${compact(v)}`} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={({ active, payload }) => {
              const row = active && (payload?.[0]?.payload as MonthTotals | undefined)
              if (!row) return null
              return (
                <Tip
                  title={`${formatMonth(row.month, "long")} · ${formatMoney(row.total, currency)}`}
                  rows={kinds
                    .filter((k) => row[k])
                    .reverse()
                    .map((k) => ({ label: KIND_LABELS[k], value: formatMoney(row[k], currency), color: `var(--kind-${k})` }))}
                  note={notes[row.month]}
                />
              )
            }}
          />
          {kinds.map((k, i) => (
            <Bar
              key={k}
              dataKey={k}
              stackId="cost"
              fill={`var(--kind-${k})`}
              stroke="var(--card)"
              strokeWidth={1.5}
              maxBarSize={26}
              radius={i === kinds.length - 1 ? [4, 4, 0, 0] : 0}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ChartContainer>
      <Legend items={kinds.map((k) => ({ label: KIND_LABELS[k], color: `var(--kind-${k})` }))} />
    </>
  )
}

const OLDER = "color-mix(in oklab, var(--muted-foreground) 40%, var(--card))"

/** One year against earlier ones: the first stands out, the second is what it is compared with, the rest are context. */
export function YearsChart({ years, currency }: { years: { year: number; months: (number | null)[] }[]; currency: string }) {
  const [current, previous, ...older] = years
  const data = Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, "0")}`,
    ...Object.fromEntries(years.map((y) => [`y${y.year}`, y.months[i]])),
  }))
  const line = { type: "monotone", dot: false, isAnimationActive: false, connectNulls: false } as const
  const colorOf = (year: number) =>
    year === current.year ? "var(--chart-1)" : year === previous?.year ? "var(--muted-foreground)" : OLDER
  return (
    <>
      <ChartContainer config={{}} className="aspect-auto h-64 w-full">
        <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }} accessibilityLayer>
          <CartesianGrid vertical={false} strokeOpacity={0.6} />
          <XAxis dataKey="month" {...TICK} minTickGap={8} tickFormatter={(m: string) => monthName(m)} />
          <YAxis {...TICK} width={52} tickFormatter={(v: number) => `${currency}${compact(v)}`} />
          <ChartTooltip
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <Tip
                  title={monthName(String(label), "long")}
                  rows={years.flatMap((y) => {
                    const value = (payload[0].payload as Record<string, number | null>)[`y${y.year}`]
                    return value == null
                      ? []
                      : [{ label: String(y.year), value: formatMoney(value, currency), color: colorOf(y.year) }]
                  })}
                />
              ) : null
            }
          />
          {older.map((y) => (
            <Line key={y.year} {...line} dataKey={`y${y.year}`} stroke={colorOf(y.year)} strokeWidth={1.5} />
          ))}
          {previous && <Line {...line} dataKey={`y${previous.year}`} stroke={colorOf(previous.year)} strokeWidth={2} />}
          <Line {...line} dataKey={`y${current.year}`} stroke={colorOf(current.year)} strokeWidth={2.5} dot={{ r: 3, fill: "var(--chart-1)" }} />
        </LineChart>
      </ChartContainer>
      <Legend
        items={[
          { label: String(current.year), color: colorOf(current.year) },
          ...(previous ? [{ label: String(previous.year), color: colorOf(previous.year) }] : []),
          ...(older.length
            ? [{ label: older.length > 1 && older[0].year - older.at(-1)!.year === older.length - 1 ? `${older.at(-1)!.year}–${older[0].year}` : older.map((y) => y.year).reverse().join(", "), color: OLDER }]
            : []),
        ]}
      />
    </>
  )
}

export type OverlayYear = { year: number; months: (number | null)[]; color: string }

/** Whole years as equals, the first one a little heavier. Costs bridge their gaps, since some bills come quarterly;
 *  a month without usage only means it wasn't entered, so there the line stops. */
export function OverlayChart({ years, bridge, format, axis }: { years: OverlayYear[]; bridge: boolean; format: (v: number) => string; axis?: (v: number) => string }) {
  const data = Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, "0")}`,
    ...Object.fromEntries(years.map((y) => [`y${y.year}`, y.months[i]])),
  }))
  return (
    <ChartContainer config={{}} className="aspect-auto h-72 w-full">
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }} accessibilityLayer>
        <CartesianGrid vertical={false} strokeOpacity={0.6} />
        <XAxis dataKey="month" {...TICK} minTickGap={8} tickFormatter={(m: string) => monthName(m)} />
        <YAxis {...TICK} width={52} tickFormatter={axis ?? compact} />
        <ChartTooltip
          content={({ active, payload, label }) => {
            if (!active || !payload?.length) return null
            const i = Number(String(label).slice(5)) - 1
            const [first, second] = years.map((y) => y.months[i])
            // with two years there's one obvious change to show; with more, the table below has them
            const change = years.length === 2 && first != null && second ? formatChange(first, second) : null
            return (
              <Tip
                title={monthName(String(label), "long")}
                rows={[
                  ...years.flatMap((y) => {
                    const value = y.months[i]
                    return value == null ? [] : [{ label: String(y.year), value: format(value), color: y.color }]
                  }),
                  ...(change ? [{ label: "Change", value: change }] : []),
                ]}
              />
            )
          }}
        />
        {[...years].reverse().map((y) => (
          <Line
            key={y.year}
            type="monotone"
            dataKey={`y${y.year}`}
            stroke={y.color}
            strokeWidth={y === years[0] ? 3 : 2}
            dot={{ r: 3, fill: y.color, stroke: "var(--card)", strokeWidth: 1 }}
            connectNulls={bridge}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartContainer>
  )
}

/** How far the first year is above or below each of the others, month by month. Bars keep the color of the year
 *  they compare with; months that either year lacks have none. */
export function DifferenceChart({ years, end, format, axis }: { years: OverlayYear[]; end: number; format: (v: number) => string; axis: (v: number) => string }) {
  const [first, ...others] = years
  const signed = (v: number, text: (v: number) => string) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${text(Math.abs(v))}`
  const gap = (y: OverlayYear, i: number) => {
    const [a, b] = [first.months[i], y.months[i]]
    return i < end && a != null && b != null ? a - b : null
  }
  const data = Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, "0")}`,
    ...Object.fromEntries(others.map((y) => [`y${y.year}`, gap(y, i)])),
  }))
  return (
    <>
      <ChartContainer config={{}} className="aspect-auto h-52 w-full">
        <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }} barGap={2} accessibilityLayer>
          <CartesianGrid vertical={false} strokeOpacity={0.6} />
          <XAxis dataKey="month" {...TICK} minTickGap={8} tickFormatter={(m: string) => monthName(m)} />
          <YAxis {...TICK} width={64} tickFormatter={(v: number) => signed(v, axis)} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={({ active, label }) => {
              if (!active || !label) return null
              const i = Number(String(label).slice(5)) - 1
              const rows = others.flatMap((y) => {
                const value = gap(y, i)
                if (value == null) return []
                const change = formatChange(first.months[i]!, y.months[i]!)
                return [{ label: `Against ${y.year}`, value: `${signed(value, format)}${change ? ` (${change})` : ""}`, color: y.color }]
              })
              return rows.length ? <Tip title={`${monthName(String(label), "long")} ${first.year}`} rows={rows} /> : null
            }}
          />
          {others.map((y) => (
            <Bar key={y.year} dataKey={`y${y.year}`} fill={y.color} maxBarSize={others.length > 1 ? 14 : 24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          ))}
          <ReferenceLine y={0} stroke="var(--muted-foreground)" />
        </BarChart>
      </ChartContainer>
      {others.length > 1 && <Legend items={others.map((y) => ({ label: `Against ${y.year}`, color: y.color }))} />}
    </>
  )
}

export type UsageBar = { month: string; now: number | null; before: number | null; estimated: boolean; bill: number | null }

export function UsageChart({ rows, year, unit, kind, currency }: { rows: UsageBar[]; year: number; unit: string; kind: Kind; currency: string }) {
  const color = `var(--kind-${kind})`
  const gray = "color-mix(in oklab, var(--muted-foreground) 45%, var(--card))"
  return (
    <>
      <ChartContainer config={{}} className="aspect-auto h-64 w-full">
        <BarChart data={rows} margin={{ left: 0, right: 0, top: 8 }} barGap={2} accessibilityLayer>
          <CartesianGrid vertical={false} strokeOpacity={0.6} />
          <XAxis dataKey="month" {...TICK} minTickGap={8} tickFormatter={(m: string) => monthName(m)} />
          <YAxis {...TICK} width={48} tickFormatter={compact} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={({ active, payload }) => {
              const row = active && (payload?.[0]?.payload as UsageBar | undefined)
              if (!row || (row.now == null && row.before == null)) return null
              const change = row.now != null && row.before ? formatChange(row.now, row.before) : null
              return (
                <Tip
                  title={monthName(row.month, "long")}
                  rows={[
                    ...(row.now != null ? [{ label: String(year), value: `${formatNumber(row.now)} ${unit}`, color }] : []),
                    ...(row.before != null ? [{ label: String(year - 1), value: `${formatNumber(row.before)} ${unit}`, color: gray }] : []),
                    ...(change ? [{ label: "Change", value: change }] : []),
                    ...(row.bill != null ? [{ label: `${year} bill`, value: formatMoney(row.bill, currency) }] : []),
                  ]}
                  note={row.estimated ? "Worked out from the bill." : undefined}
                />
              )
            }}
          />
          <Bar dataKey="before" fill={gray} maxBarSize={14} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="now" fill={color} maxBarSize={14} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      <Legend items={[{ label: String(year - 1), color: gray }, { label: String(year), color }]} />
    </>
  )
}

export function DailyChart({ rows, unit, kind, format }: { rows: { date: string; amount: number }[]; unit: string; kind: Kind; format: (d: string) => string }) {
  return (
    <ChartContainer config={{}} className="aspect-auto h-48 w-full">
      <BarChart data={rows} margin={{ left: 0, right: 0, top: 8 }} barCategoryGap={2} accessibilityLayer>
        <CartesianGrid vertical={false} strokeOpacity={0.6} />
        <XAxis dataKey="date" {...TICK} minTickGap={24} tickFormatter={format} />
        <YAxis {...TICK} width={48} tickFormatter={compact} />
        <ChartTooltip
          cursor={{ fill: "var(--muted)", opacity: 0.6 }}
          content={({ active, payload }) => {
            const row = active && (payload?.[0]?.payload as { date: string; amount: number } | undefined)
            return row ? <Tip title={format(row.date)} rows={[{ label: "Used", value: `${formatNumber(row.amount, 1)} ${unit}` }]} /> : null
          }}
        />
        <Bar dataKey="amount" fill={`var(--kind-${kind})`} maxBarSize={20} radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  )
}
