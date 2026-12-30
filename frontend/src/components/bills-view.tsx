import { CalendarDays, Paperclip, Plus, Scale, ScanLine, StickyNote, TrendingDown, TrendingUp } from "lucide-react"
import { useState } from "react"

import type { BillTarget } from "@/components/bill-dialog"
import { CompareYears } from "@/components/compare-years"
import { KindIcon } from "@/components/kind-icon"
import { Stat } from "@/components/stat"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { YearSelect } from "@/components/year-select"
import { useChange } from "@/hooks/use-data"
import { api, type Overview, type UsageMonth } from "@/lib/api"
import { againstYear, sum, usageByBill, type YearComparison } from "@/lib/costs"
import { formatChange, formatMoney, formatMonth, formatUsage, monthName } from "@/lib/format"

const CELL = "block w-full rounded-sm px-1.5 py-1 text-right tabular-nums outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"

export function BillsView({ data, onAdd }: { data: Overview; onAdd: (t: BillTarget) => void }) {
  const thisYear = Number(data.today.slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [view, setView] = useState<"table" | "compare">("table")
  const [noteMonth, setNoteMonth] = useState<string | null>(null)
  const years = [...new Set([thisYear + 1, thisYear, ...data.bills.map((b) => Number(b.month.slice(0, 4)))])].sort((a, b) => b - a)

  const bills = data.bills.filter((b) => b.month.startsWith(`${year}-`))
  // retired services still show in the years they were paid
  const services = data.services.filter((s) => bills.some((b) => b.service_id === s.id) || (s.active && year >= thisYear))
  const cell = new Map(bills.map((b) => [`${b.service_id}:${b.month}`, b]))
  const usage = new Map(services.filter((s) => s.unit).map((s) => [s.id, usageByBill(data, s)]))
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`)
  const total = (match: (b: Overview["bills"][number]) => boolean) => sum(bills.filter(match).map((b) => b.amount))

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <YearSelect years={years} value={year} onChange={setYear} />
          <Tabs value={view} onValueChange={(v) => setView(v as typeof view)}>
            <TabsList aria-label="How to show the bills">
              <TabsTrigger value="table">Table</TabsTrigger>
              <TabsTrigger value="compare">Compare</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onAdd({ scan: true })}>
            <ScanLine /> Scan a bill
          </Button>
          <Button onClick={() => onAdd({})}>
            <Plus /> Add a bill
          </Button>
        </div>
      </div>

      <YearStats data={data} year={year} total={total(() => true)} />

      {view === "compare" ? (
        <CompareYears data={data} year={year} />
      ) : (
        <>
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="sticky left-0 bg-card">Month</TableHead>
                  {services.map((s) => (
                    <TableHead key={s.id} className="text-right">
                      <span className="inline-flex items-center gap-1.5">
                        <KindIcon kind={s.kind} /> {s.name}
                      </span>
                    </TableHead>
                  ))}
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="w-10">
                    <span className="sr-only">Notes</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {months.map((month) => {
                  const monthTotal = total((b) => b.month === month)
                  return (
                    <TableRow key={month}>
                      <TableCell className="sticky left-0 bg-card font-medium">{monthName(month)}</TableCell>
                      {services.map((s) => {
                        const bill = cell.get(`${s.id}:${month}`)
                        const used = usage.get(s.id)?.get(month)
                        const usedText = used && `${used.estimated ? "~" : ""}${formatUsage(used.amount, s.unit)}`
                        return (
                          <TableCell key={s.id} className="p-1">
                            <button
                              type="button"
                              className={CELL}
                              title={bill?.note || undefined}
                              aria-label={bill ? `Edit ${s.name}, ${formatMonth(month)}: ${formatMoney(bill.amount, data.currency)}${s.unit ? `, ${usedText ?? `no ${s.unit} entered`}` : ""}` : `Add ${s.name}, ${formatMonth(month)}`}
                              onClick={() => onAdd({ serviceId: s.id, month })}
                            >
                              {bill ? (
                                <span className="inline-flex items-center gap-1">
                                  {bill.file && <Paperclip className="size-3 text-muted-foreground" />}
                                  {formatMoney(bill.amount, data.currency)}
                                </span>
                              ) : (
                                <span className="text-muted-foreground/50">–</span>
                              )}
                              {bill && s.unit && (
                                <span className="block text-xs">
                                  {usedText ? (
                                    <span className="text-muted-foreground">{usedText}</span>
                                  ) : (
                                    <span className="rounded-full border border-dashed border-amber-600/60 px-1.5 text-amber-700 dark:border-amber-400/50 dark:text-amber-400">
                                      no {s.unit}
                                    </span>
                                  )}
                                </span>
                              )}
                            </button>
                          </TableCell>
                        )
                      })}
                      <TableCell className="text-right font-medium tabular-nums">{monthTotal ? formatMoney(monthTotal, data.currency) : ""}</TableCell>
                      <TableCell className="p-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title={data.notes[month] ?? "Add a note"}
                          aria-label={data.notes[month] ? `Note for ${formatMonth(month)}: ${data.notes[month]}` : `Add a note to ${formatMonth(month)}`}
                          onClick={() => setNoteMonth(month)}
                        >
                          <StickyNote className={data.notes[month] ? "text-foreground" : "text-muted-foreground/30"} />
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell className="sticky left-0 bg-card">Total</TableCell>
                  {services.map((s) => (
                    <TableCell key={s.id} className="px-2.5 text-right tabular-nums">
                      {formatMoney(total((b) => b.service_id === s.id), data.currency)}
                      <UsageTotal unit={s.unit} usage={bills.filter((b) => b.service_id === s.id).map((b) => usage.get(s.id)?.get(b.month))} />
                    </TableCell>
                  ))}
                  <TableCell className="text-right tabular-nums">{formatMoney(total(() => true), data.currency)}</TableCell>
                  <TableCell />
                </TableRow>
              </TableFooter>
            </Table>
          </CardContent>
        </Card>
        <p className="text-xs text-muted-foreground">
          Select an amount to change it or its usage, or a dash to add a bill.
          {[...usage.values()].some((u) => months.some((m) => u.get(m)?.estimated)) && " Usage with a ~ is worked out from the bill and the rates."}
        </p>
        </>
      )}

      <Dialog open={!!noteMonth} onOpenChange={(open) => !open && setNoteMonth(null)}>
        <DialogContent>
          {noteMonth && <NoteForm key={noteMonth} household={data.household.id} month={noteMonth} text={data.notes[noteMonth] ?? ""} onClose={() => setNoteMonth(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** What a service used all year, and for how many of its bills that is known when it isn't all of them. */
function UsageTotal({ unit, usage }: { unit: string; usage: (UsageMonth | undefined)[] }) {
  const known = usage.filter((u) => u != null)
  if (!known.length) return null
  return (
    <span className="block text-xs font-normal text-muted-foreground">
      {known.some((u) => u.estimated) && "~"}
      {formatUsage(sum(known.map((u) => u.amount)), unit)}
      {known.length < usage.length && <span className="block">{known.length} of {usage.length} bills</span>}
    </span>
  )
}

function YearStats({ data, year, total }: { data: Overview; year: number; total: number }) {
  const { currency } = data
  const before = year - 1
  const against = againstYear(data.bills, data.services, year, data.today.slice(0, 7))
  const lastYear = sum(data.bills.filter((b) => b.month.startsWith(`${before}-`)).map((b) => b.amount))
  const diff = against ? against.now - against.before : 0
  // the word joiner keeps a minus sign on the same line as its amount
  const signed = (v: number) => `${v > 0 ? "+" : ""}${formatMoney(v, currency, false)}`.replace("−", "−\u2060")
  const mover = (c: YearComparison | null | undefined, none: string) =>
    c
      ? { value: `${c.service.name} ${signed(c.now - c.before)}`, detail: `${formatMoney(c.now, currency, false)}, from ${formatMoney(c.before, currency, false)}` }
      : { value: "—", detail: against ? none : `Nothing to compare with ${before}` }
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          icon={CalendarDays}
          label={`${year} total`}
          value={formatMoney(total, currency, false)}
          detail={lastYear ? `${before} came to ${formatMoney(lastYear, currency, false)}` : `No bills in ${before}`}
        />
        <Stat
          icon={Scale}
          label={`Against ${before}`}
          value={against ? signed(diff) : "—"}
          detail={against ? `${formatChange(against.now, against.before)} on the same bills and months` : `Nothing to compare with ${before}`}
        />
        <Stat icon={TrendingUp} label="Up the most" {...mover(against?.up, `Nothing cost more than in ${before}`)} />
        <Stat icon={TrendingDown} label="Down the most" {...mover(against?.down, `Nothing cost less than in ${before}`)} />
      </div>
      {!!against?.skipped.length && (
        <p className="text-xs text-muted-foreground">
          Not compared, because only one of the two years has bills: {against.skipped.map((s) => s.name).join(", ")}.
        </p>
      )}
    </div>
  )
}

function NoteForm({ household, month, text, onClose }: { household: number; month: string; text: string; onClose: () => void }) {
  const [value, setValue] = useState(text)
  const save = useChange(() => api.saveNote(household, month, value), onClose)
  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate(undefined)
      }}
    >
      <DialogHeader>
        <DialogTitle>{formatMonth(month, "long")}</DialogTitle>
        <DialogDescription>What was different this month? It shows up on the chart.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Textarea aria-label="Note" placeholder="Sprinklers on, guests for two weeks…" maxLength={500} value={value} onChange={(e) => setValue(e.target.value)} />
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
