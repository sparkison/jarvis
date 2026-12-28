import { FileUp, Gauge, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { parseNumber } from "@/lib/input"

import { DailyChart, UsageChart } from "@/components/charts"
import { KindIcon } from "@/components/kind-icon"
import { RatesDialog, type RatesTarget } from "@/components/rates-dialog"
import { ReadingDialog } from "@/components/reading-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { YearSelect } from "@/components/year-select"
import { useChange } from "@/hooks/use-data"
import { api, type Overview, type Plan, type Service } from "@/lib/api"
import { addMonths, costOf, monthsUpTo, planFor, spentPerTier, sum, tierCosts } from "@/lib/costs"
import { formatDay, formatMoney, formatMonth, formatNumber, formatShortDay, formatUsage, monthName } from "@/lib/format"

export function UsageView({ data }: { data: Overview }) {
  const services = data.services.filter((s) => s.active && s.unit)
  const [picked, setPicked] = useState<number | null>(null)
  // open on whichever has the most to show
  const richest = [...services].sort((a, b) => data.metered[b.id].usage.length - data.metered[a.id].usage.length)[0]
  const service = services.find((s) => s.id === picked) ?? richest
  if (!service) return <p className="p-12 text-center text-muted-foreground">Give a service a unit in Settings to track its usage.</p>

  return (
    <div className="flex flex-col gap-4">
      <Tabs value={String(service.id)} onValueChange={(v) => setPicked(Number(v))}>
        <TabsList aria-label="Service">
          {services.map((s) => (
            <TabsTrigger key={s.id} value={String(s.id)} className="px-3">
              <KindIcon kind={s.kind} /> {s.name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <ServiceUsage key={service.id} data={data} service={service} />
    </div>
  )
}

function ServiceUsage({ data, service }: { data: Overview; service: Service }) {
  const { usage } = data.metered[service.id]
  const plans = data.plans.filter((p) => p.service_id === service.id)
  const daily = data.daily.filter((d) => d.service_id === service.id).slice(-60)
  const [year, setYear] = useState(() => Number((usage.at(-1)?.month ?? data.today).slice(0, 4)))
  const [rates, setRates] = useState<RatesTarget | null>(null)
  const [reading, setReading] = useState(false)
  const years = [...new Set([year, ...usage.map((u) => Number(u.month.slice(0, 4)))])].sort((a, b) => b - a)
  const byMonth = new Map(usage.map((u) => [u.month, u]))
  const months = monthsUpTo(`${year}-12`, 12)
  const plan = planFor(plans, data.today.slice(0, 7))

  return (
    <>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <CycleCard data={data} service={service} plan={plan} onReading={() => setReading(true)} />
        <RatesCard data={data} service={service} plans={plans} plan={plan} onEdit={setRates} />
      </div>

      {daily.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>From the meter</CardTitle>
            <CardDescription>
              {service.unit} per day, {formatShortDay(daily[0].date)} to {formatDay(daily.at(-1)!.date)}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DailyChart rows={daily} unit={service.unit} kind={service.kind} format={formatShortDay} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>
            {service.name} used, in {service.unit}
          </CardTitle>
          <CardDescription>{service.lag > 0 ? "By the month it was used. The bill comes later." : "By month"}</CardDescription>
          <CardAction>
            <YearSelect years={years} value={year} onChange={setYear} />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {usage.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">
              No usage yet. Add the {service.unit} from a bill on the Bills tab, or scan the bill to have it read for you.
            </p>
          ) : (
            <>
              <UsageChart
                year={year}
                unit={service.unit}
                kind={service.kind}
                currency={data.currency}
                rows={months.map((month) => {
                  const now = byMonth.get(month)
                  return {
                    month, now: now?.amount ?? null, before: byMonth.get(addMonths(month, -12))?.amount ?? null,
                    estimated: !!now?.estimated, bill: now?.bill ?? null,
                  }
                })}
              />
              <UsageTable data={data} service={service} months={months} year={year} />
            </>
          )}
        </CardContent>
      </Card>

      <ReadingsCard data={data} service={service} />
      <RatesDialog data={data} service={service} target={rates} onClose={() => setRates(null)} />
      <ReadingDialog data={data} service={service} open={reading} onClose={() => setReading(false)} />
    </>
  )
}

function UsageTable({ data, service, months, year }: { data: Overview; service: Service; months: string[]; year: number }) {
  const rows = data.metered[service.id].usage.filter((u) => months.includes(u.month))
  if (!rows.length) return <p className="text-muted-foreground">Nothing recorded for {year}.</p>
  const totalOf = (values: (number | null)[]) => {
    const known = values.filter((v) => v != null)
    return known.length ? formatMoney(sum(known), data.currency) : ""
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Used in</TableHead>
          <TableHead className="text-right">{service.unit}</TableHead>
          <TableHead className="text-right">Bill</TableHead>
          <TableHead className="text-right">By the rates</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((u) => {
          const off = u.expected != null && u.bill != null && Math.abs(u.expected - u.bill) > 0.02 ? u.bill - u.expected : 0
          return (
            <TableRow key={u.month}>
              <TableCell>{monthName(u.month, "long")}</TableCell>
              <TableCell className="text-right tabular-nums">
                {u.estimated && (
                  <Badge variant="outline" className="mr-2" title="Worked out from the bill and the rates">
                    from bill
                  </Badge>
                )}
                {formatNumber(u.amount, 1)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(u.bill, data.currency)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {off ? (
                  <span className="inline-flex items-center gap-1.5" title={`The bill was ${formatMoney(Math.abs(off), data.currency)} ${off > 0 ? "more" : "less"}`}>
                    <TriangleAlert className="size-3.5 text-amber-600 dark:text-amber-400" aria-label="Differs from the bill" />
                    {formatMoney(u.expected, data.currency)}
                  </span>
                ) : (
                  formatMoney(u.expected, data.currency)
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
      <TableFooter>
        <TableRow>
          <TableCell>
            Total{rows.length < 12 && <span className="font-normal text-muted-foreground">, {rows.length} {rows.length > 1 ? "months" : "month"}</span>}
          </TableCell>
          <TableCell className="text-right tabular-nums">
            {rows.some((u) => u.estimated) && "~"}
            {formatNumber(sum(rows.map((u) => u.amount)), 1)}
          </TableCell>
          <TableCell className="text-right tabular-nums">{totalOf(rows.map((u) => u.bill))}</TableCell>
          <TableCell className="text-right tabular-nums">{totalOf(rows.map((u) => u.expected))}</TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  )
}

function CycleCard({ data, service, plan, onReading }: { data: Overview; service: Service; plan?: Plan; onReading: () => void }) {
  const { current } = data.metered[service.id]
  const file = useRef<HTMLInputElement>(null)
  const upload = useChange(
    async (f: File) => api.importMeter(service.id, await f.text()),
    (r) => toast.success(`${r.days} days read from “${r.column}”: ${formatUsage(r.total, service.unit)} in total`),
  )
  const money = (v: number | null) => formatMoney(v, data.currency)

  return (
    <Card>
      <CardHeader>
        <CardTitle>This billing cycle</CardTitle>
        <CardDescription>
          {current && !current.stale
            ? `Since ${current.start_estimated ? "about " : ""}${formatDay(current.start)}, day ${current.days} of about ${current.length}`
            : "Where the next bill is heading"}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {current && !current.stale ? (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="text-xs text-muted-foreground">Used so far</div>
                <div className="text-2xl font-semibold">{formatUsage(current.used, service.unit)}</div>
                <div className="text-xs text-muted-foreground">
                  {current.per_day != null ? `${formatNumber(current.per_day)} a day` : "First day"}
                  {current.cost != null && ` · ${money(current.cost)} so far`}
                </div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">On course for</div>
                <div className="text-2xl font-semibold">
                  {current.projected_cost != null ? `~${money(current.projected_cost)}` : current.projected != null ? formatUsage(current.projected, service.unit) : "—"}
                </div>
                {current.projected_cost != null && (
                  <div className="text-xs text-muted-foreground">{formatUsage(current.projected, service.unit)} at this pace</div>
                )}
              </div>
            </div>
            {current.next_tier_in != null && current.next_rate != null && plan && (
              <p>
                {formatUsage(current.next_tier_in, service.unit)} left before the price goes to {money(current.next_rate)}
                {plan.per > 1 ? ` per ${formatNumber(plan.per)}` : ` per ${service.unit}`}.
              </p>
            )}
          </>
        ) : (
          <div className="flex items-start gap-3 text-muted-foreground">
            <Gauge className="mt-0.5 size-4 shrink-0" />
            <p>
              {current
                ? `The last reading is from ${formatDay(current.as_of)}, too old to predict a bill.`
                : "Nothing to go on yet."}{" "}
              Read the meter on the day the bill is made up, then again whenever you like, and Jarvis works out where the bill is heading.
            </p>
          </div>
        )}
        {current?.start_estimated && !current.stale && (
          <p className="text-xs text-muted-foreground">
            The start is an estimate, one month after another from your last billing reading. Add a reading from the day a bill was made up to correct it.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onReading}>
            <Plus /> Add a reading
          </Button>
          <Button size="sm" variant="outline" disabled={upload.isPending} onClick={() => file.current?.click()}>
            <FileUp /> Import a meter file
          </Button>
          <input
            ref={file}
            type="file"
            accept=".csv,.tsv,.txt,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) upload.mutate(f)
              e.target.value = ""
            }}
          />
        </div>
      </CardContent>
    </Card>
  )
}

function RatesCard({ data, service, plans, plan, onEdit }: { data: Overview; service: Service; plans: Plan[]; plan?: Plan; onEdit: (t: RatesTarget) => void }) {
  const [guess, setGuess] = useState("")
  const { usage } = data.metered[service.id]
  const money = (v: number) => formatMoney(v, data.currency)
  const amount = parseNumber(guess)
  const recent = usage.slice(-12)
  const spent = plan ? spentPerTier(recent, plans, plan) : []
  const tiered = !!plan && plan.tiers.length > 1

  return (
    <Card>
      <CardHeader>
        <CardTitle>Rates</CardTitle>
        <CardDescription>{plan ? `Since ${formatMonth(plan.starts)}${plan.name ? ` · ${plan.name}` : ""}` : "What your provider charges"}</CardDescription>
        <CardAction className="flex gap-1">
          {plan && (
            <Button variant="ghost" size="sm" onClick={() => onEdit({ plan, isNew: false })}>
              <Pencil /> Edit
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => onEdit({ plan, isNew: true })}>
            <Plus /> {plan ? "New rates" : "Add rates"}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!plan ? (
          <p className="text-muted-foreground">With rates, Jarvis can predict the next bill and check the ones that arrive. Scanning a bill can fill them in.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tiered ? "Tier" : "Charge"}</TableHead>
                  <TableHead className="text-right">Per {plan.per > 1 ? `${formatNumber(plan.per)} ${service.unit}` : service.unit}</TableHead>
                  {tiered && recent.length > 0 && <TableHead className="text-right">Last {recent.length} months</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {plan.tiers.map((t, i) => {
                  const from = plan.tiers[i - 1]?.up_to
                  return (
                    <TableRow key={i}>
                      <TableCell>
                        {!tiered ? "All usage" : t.up_to == null ? `Over ${formatNumber(from)}` : from ? `${formatNumber(from)} to ${formatNumber(t.up_to)}` : `First ${formatNumber(t.up_to)}`}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{t.rate ? (t.rate < 1 ? `${data.currency}${t.rate}` : money(t.rate)) : "included"}</TableCell>
                      {tiered && recent.length > 0 && <TableCell className="text-right tabular-nums">{money(spent[i])}</TableCell>}
                    </TableRow>
                  )
                })}
                <TableRow>
                  <TableCell className="whitespace-normal">
                    Fixed, every month
                    <span className="block text-xs text-muted-foreground">{plan.fees.map((f) => f.name).join(", ")}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{money(costOf(plan, 0))}</TableCell>
                  {tiered && recent.length > 0 && <TableCell />}
                </TableRow>
              </TableBody>
            </Table>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`guess-${service.id}`}>What would</label>
              <Input id={`guess-${service.id}`} inputMode="numeric" className="w-24" placeholder={plan.per > 1 ? "15,000" : "800"} value={guess} onChange={(e) => setGuess(e.target.value)} />
              <span>{service.unit} cost?</span>
              {amount != null && amount >= 0 && (
                <span className="font-semibold" aria-live="polite">
                  {money(costOf(plan, amount))}
                  <span className="ml-1 font-normal text-muted-foreground">({money(tierCosts(plan, amount).reduce((a, b) => a + b, 0))} of it for usage)</span>
                </span>
              )}
            </div>
            {plans.length > 1 && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">All {plans.length} sets of rates</summary>
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {[...plans].reverse().map((p) => (
                    <li key={p.id}>
                      <Button variant="outline" size="xs" onClick={() => onEdit({ plan: p, isNew: false })}>
                        From {formatMonth(p.starts)}
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

function ReadingsCard({ data, service }: { data: Overview; service: Service }) {
  const [all, setAll] = useState(false)
  const remove = useChange((id: number) => api.deleteReading(id))
  const readings = data.readings.filter((r) => r.service_id === service.id).reverse()
  if (!readings.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Meter readings</CardTitle>
        <CardDescription>{readings.length} in total</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead className="text-right">Reading ({service.unit})</TableHead>
              <TableHead className="text-right">Since the one before</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(all ? readings : readings.slice(0, 6)).map((r, i) => {
              const previous = readings[i + 1]
              return (
                <TableRow key={r.id}>
                  <TableCell>
                    {formatDay(r.date)}
                    {r.cycle_start && (
                      <Badge variant="outline" className="ml-2">
                        billing
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(r.value)}</TableCell>
                  <TableCell className="text-right tabular-nums">{previous ? formatNumber(r.value - previous.value) : "—"}</TableCell>
                  <TableCell className="p-1 text-right">
                    <Button variant="ghost" size="icon-sm" aria-label={`Delete the reading of ${formatDay(r.date)}`} disabled={remove.isPending} onClick={() => remove.mutate(r.id)}>
                      <Trash2 />
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {readings.length > 6 && (
          <Button variant="outline" size="sm" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : "Show all"}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
