import { Paperclip, Plus, ScanLine, StickyNote } from "lucide-react"
import { useState } from "react"

import type { BillTarget } from "@/components/bill-dialog"
import { KindIcon } from "@/components/kind-icon"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { YearSelect } from "@/components/year-select"
import { useChange } from "@/hooks/use-data"
import { api, type Overview } from "@/lib/api"
import { sum } from "@/lib/costs"
import { formatMoney, formatMonth, monthName } from "@/lib/format"

const CELL = "block w-full rounded-sm px-1.5 py-1 text-right tabular-nums outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"

export function BillsView({ data, onAdd }: { data: Overview; onAdd: (t: BillTarget) => void }) {
  const thisYear = Number(data.today.slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [noteMonth, setNoteMonth] = useState<string | null>(null)
  const years = [...new Set([thisYear + 1, thisYear, ...data.bills.map((b) => Number(b.month.slice(0, 4)))])].sort((a, b) => b - a)

  const bills = data.bills.filter((b) => b.month.startsWith(`${year}-`))
  // retired services still show in the years they were paid
  const services = data.services.filter((s) => bills.some((b) => b.service_id === s.id) || (s.active && year >= thisYear))
  const cell = new Map(bills.map((b) => [`${b.service_id}:${b.month}`, b]))
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`)
  const total = (match: (b: Overview["bills"][number]) => boolean) => sum(bills.filter(match).map((b) => b.amount))

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <YearSelect years={years} value={year} onChange={setYear} />
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onAdd({ scan: true })}>
            <ScanLine /> Scan a bill
          </Button>
          <Button onClick={() => onAdd({})}>
            <Plus /> Add a bill
          </Button>
        </div>
      </div>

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
                      return (
                        <TableCell key={s.id} className="p-1">
                          <button
                            type="button"
                            className={CELL}
                            title={bill?.note || undefined}
                            aria-label={bill ? `Edit ${s.name}, ${formatMonth(month)}: ${formatMoney(bill.amount, data.currency)}` : `Add ${s.name}, ${formatMonth(month)}`}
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
                  </TableCell>
                ))}
                <TableCell className="text-right tabular-nums">{formatMoney(total(() => true), data.currency)}</TableCell>
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">Select an amount to change it, or a dash to add one.</p>

      <Dialog open={!!noteMonth} onOpenChange={(open) => !open && setNoteMonth(null)}>
        <DialogContent>
          {noteMonth && <NoteForm key={noteMonth} month={noteMonth} text={data.notes[noteMonth] ?? ""} onClose={() => setNoteMonth(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function NoteForm({ month, text, onClose }: { month: string; text: string; onClose: () => void }) {
  const [value, setValue] = useState(text)
  const save = useChange(() => api.saveNote(month, value), onClose)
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
      <Textarea aria-label="Note" placeholder="Sprinklers on, guests for two weeks…" maxLength={500} value={value} onChange={(e) => setValue(e.target.value)} />
      <DialogFooter>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
