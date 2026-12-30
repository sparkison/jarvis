import { useMutation } from "@tanstack/react-query"
import { FileText, Loader2, ScanLine, Trash2 } from "lucide-react"
import { type FormEvent, useRef, useState } from "react"
import { toast } from "sonner"
import { parseNumber, validMonth } from "@/lib/input"

import { Field, MonthInput } from "@/components/field"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useChange, useHouseholds } from "@/hooks/use-data"
import { api, type Draft, type Overview } from "@/lib/api"
import { addMonths } from "@/lib/costs"
import { formatMoney, formatMonth, formatNumber } from "@/lib/format"
import { scanBill } from "@/lib/scan"

/** Which bill: an existing one, or a new one for this service and month. */
export type BillTarget = { serviceId?: number; month?: string; scan?: boolean }

export function BillDialog({ data, target, onClose }: { data: Overview; target: BillTarget | null; onClose: () => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {target && <BillForm data={data} target={target} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function BillForm({ data, target, onClose }: { data: Overview; target: BillTarget; onClose: () => void }) {
  const services = data.services.filter((s) => s.active || s.id === target.serviceId)
  const existing = data.bills.find((b) => b.service_id === target.serviceId && b.month === target.month)
  const usageOf = (serviceId: number, month: string) => {
    const service = data.services.find((s) => s.id === serviceId)
    const row = service && data.metered[serviceId]?.usage.find((u) => u.month === addMonths(month, -service.lag))
    return row && !row.estimated ? row.amount : null
  }

  const { data: households = [] } = useHouseholds()
  const [serviceId, setServiceId] = useState(target.serviceId ?? services[0]?.id)
  const [month, setMonth] = useState(target.month ?? data.today.slice(0, 7))
  const [amount, setAmount] = useState(existing ? existing.amount.toFixed(2) : "")
  const [usage, setUsage] = useState(() => {
    const u = target.serviceId && target.month ? usageOf(target.serviceId, target.month) : null
    return u == null ? "" : String(u)
  })
  const [note, setNote] = useState(existing?.note ?? "")
  const [draft, setDraft] = useState<Draft | null>(null)
  const [attachment, setAttachment] = useState<Blob | null>(null)
  const [saveRates, setSaveRates] = useState(false)
  const [repeat, setRepeat] = useState(false)
  const thisMonth = data.today.slice(0, 7)
  const lastMonth = `${Number(thisMonth.slice(0, 4)) + 1}-12` // bills can be entered through the end of next year
  const [throughChoice, setThrough] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const service = services.find((s) => s.id === serviceId)
  const cost = parseNumber(amount)
  const used = service?.unit ? parseNumber(usage) : null
  const valid = service && validMonth(month) && cost != null && !Number.isNaN(cost) && !Number.isNaN(used)
  const taken = data.bills.find((b) => b.service_id === serviceId && b.month === month && b.id !== existing?.id)
  // Adding a bill for a month that has one updates it: that's how a scan completes an amount imported earlier.
  // Moving an existing bill onto another would lose one of them.
  const updates = existing ? undefined : taken
  const blocked = !!existing && !!taken

  // for bills that hardly change: the same amount in the empty months after this one
  const canRepeat = !draft && validMonth(month) && month < lastMonth
  // catching up ends at this month; entering ahead fills the rest of the year
  const yearEnd = `${month.slice(0, 4)}-12`
  const through = throughChoice ?? (month < thisMonth ? thisMonth : month < yearEnd ? yearEnd : lastMonth)
  const repeats = canRepeat && repeat
  const throughOk = validMonth(through) && through > month && through <= lastMonth && through <= addMonths(month, 120)
  const empty: string[] = []
  if (repeats && throughOk)
    for (let m = addMonths(month, 1); m <= through; m = addMonths(m, 1))
      if (!data.bills.some((b) => b.service_id === serviceId && b.month === m)) empty.push(m)

  const rates = draft?.rates && draft.rates.unit === service?.unit ? draft.rates : null
  const lines = rates ? draft!.lines.filter((l) => l.unit === rates.unit) : []

  const scan = useMutation({
    mutationFn: (f: File) => scanBill(data.household.id, f),
    onSuccess: ({ draft: d, attachment: a }) => {
      setDraft(d)
      setAttachment(a)
      if (d.service_id) setServiceId(d.service_id)
      // never guess: the wrong month would replace another bill
      if (d.month || !target.month) setMonth(d.month ?? "-")
      if (d.amount != null) setAmount(d.amount.toFixed(2))
      if (d.usage != null) setUsage(String(d.usage))
      const credits = d.lines.filter((l) => l.kind === "credit")
      if (credits.length && !note) setNote(credits.map((l) => `${l.name}: ${formatMoney(l.amount, data.currency)}`).join(", ").slice(0, 500))
      const unread = [d.amount == null && "amount", !d.month && !target.month && "month", d.usage == null && services.find((s) => s.id === (d.service_id ?? serviceId))?.unit && "usage"].filter(Boolean)
      if (unread.length) toast.warning(`Couldn’t read the ${unread.join(" or the ")}. Fill it in below.${a.type === "application/pdf" ? "" : " A PDF reads more reliably than a photo."}`)
    },
    onError: (e) => toast.error(e.message),
  })

  const save = useChange(
    async () => {
      if (!service || cost == null) return
      const id = await api.saveBill(existing?.id ?? updates?.id ?? null, {
        service_id: service.id, month, amount: cost,
        usage: used ?? (updates && service.unit ? usageOf(service.id, month) : null), note: note || updates?.note || "", source: draft ? "scan" : "manual",
      })
      // the bill itself is saved by now, so trouble with the extras is told, not thrown
      try {
        if (empty.length) await api.repeatBill({ service_id: service.id, after: month, through, amount: cost })
        if (attachment) await api.attach(id, attachment)
        if (saveRates && rates) {
          const starts = addMonths(month, -service.lag)
          await api.savePlan({
            id: data.plans.find((p) => p.service_id === service.id && p.starts === starts)?.id,
            service_id: service.id, name: "From a bill", starts, per: 1,
            fees: [{ name: "Fixed charges", amount: rates.fixed }],
            tiers: [{ up_to: null, rate: rates.per_unit }],
          })
        }
      } catch (e) {
        toast.warning(`The bill is saved, but not everything with it: ${(e as Error).message}`)
      }
    },
    () => {
      toast.success(`${service?.name} for ${formatMonth(month)}${empty.length ? ` to ${formatMonth(through)}` : ""} saved`)
      onClose()
    },
  )
  const remove = useChange(() => api.deleteBill(existing!.id), onClose)

  return (
    <form
      className="contents"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        if (valid && !blocked && (!repeats || throughOk)) save.mutate(undefined)
      }}
    >
      <DialogHeader>
        <DialogTitle>{existing ? "Edit bill" : "Add a bill"}
          {households.length > 1 && ` for ${data.household.name}`}
        </DialogTitle>
        <DialogDescription>Read a PDF or photo to fill this in, or type it. Bills are read on your own devices.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <input
          ref={file}
          type="file"
          accept="application/pdf,image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) scan.mutate(f)
            e.target.value = ""
          }}
        />
        <Button type="button" variant="outline" className="h-14 border-dashed" autoFocus={target.scan} disabled={scan.isPending} onClick={() => file.current?.click()}>
          {scan.isPending ? <Loader2 className="animate-spin" /> : <ScanLine />}
          {scan.isPending ? "Reading the bill…" : draft ? "Read another file" : "Choose a PDF or take a photo"}
        </Button>
        {draft && (
          <p className="text-xs text-muted-foreground">
            Check these against the bill before saving
            {draft.period_start && draft.period_end && ` (service ${draft.period_start} to ${draft.period_end})`}. The file is kept with it.
          </p>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Service">
            {(id) => (
              <Select value={serviceId ? String(serviceId) : ""} onValueChange={(v) => setServiceId(Number(v))}>
                <SelectTrigger id={id} className="w-full">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {services.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <Field label="Month">{(id) => <MonthInput id={id} value={month} onChange={setMonth} />}</Field>
          <Field label={`Amount (${data.currency})`}>
            {(id) => <Input id={id} inputMode="decimal" placeholder="0.00" value={amount} aria-invalid={Number.isNaN(cost)} onChange={(e) => setAmount(e.target.value)} />}
          </Field>
          {service?.unit && (
            <Field label={`Usage (${service.unit})`} hint={service.lag && validMonth(month) ? `Used in ${formatMonth(addMonths(month, -service.lag))}. Optional.` : "Optional."}>
              {(id) => <Input id={id} inputMode="decimal" value={usage} aria-invalid={Number.isNaN(used)} onChange={(e) => setUsage(e.target.value)} />}
            </Field>
          )}
        </div>
        <Field label="Note">{(id) => <Input id={id} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />}</Field>

        {canRepeat && (
          <div className="flex flex-col gap-3">
            <Label className="font-normal">
              <Switch checked={repeat} onCheckedChange={setRepeat} /> Same amount in later months
            </Label>
            {repeat && (
              <Field
                label="Through"
                hint={
                  !throughOk
                    ? `Choose a month after ${formatMonth(month)}, up to ${formatMonth(lastMonth)} and at most ten years on.`
                    : `Fills ${empty.length} empty ${empty.length === 1 ? "month" : "months"}. Months that already have a bill keep theirs.`
                }
              >
                {(id) => <MonthInput id={id} value={through} onChange={setThrough} />}
              </Field>
            )}
          </div>
        )}

        {service && rates && validMonth(month) && (
          <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
            <p className="text-muted-foreground">
              With every charge that follows usage counted in, a {service.unit} costs {data.currency}
              {rates.per_unit.toFixed(4)}. Another {formatMoney(rates.fixed, data.currency)} is fixed.
              {rates.credit > 0 && ` The one-time credit of ${formatMoney(rates.credit, data.currency)} is left out of the rates.`}
            </p>
            <details className="text-muted-foreground">
              <summary className="cursor-pointer">The {lines.length} charges on the bill</summary>
              <ul className="mt-2 flex flex-col gap-1">
                {lines.map((l, i) => (
                  <li key={i} className="flex justify-between gap-3">
                    <span className="truncate">
                      {l.name}
                      {l.kind === "fixed" && " (fixed)"}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {l.quantity != null && `${formatNumber(l.quantity, 2)} × ${data.currency}${l.rate} = `}
                      {l.percent != null && `${l.percent}% = `}
                      {formatMoney(l.amount, data.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
            <Label className="text-sm font-normal">
              <Switch checked={saveRates} onCheckedChange={setSaveRates} /> Save as the rates from {formatMonth(addMonths(month, -service.lag))} on
            </Label>
          </div>
        )}
        {existing?.file && (
          <a href={`api/bills/${existing.id}/file`} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm underline underline-offset-4">
            <FileText className="size-4" /> Open the attached bill
          </a>
        )}
        {taken && (
          <p role="alert" className={blocked ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
            {blocked
              ? `${service?.name} already has a bill for ${formatMonth(month)}, of ${formatMoney(taken.amount, data.currency)}. Delete that one first.`
              : `${service?.name} for ${formatMonth(month)} is already entered as ${formatMoney(taken.amount, data.currency)}. Saving updates it.`}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        {existing && (
          <Button type="button" variant="destructive" className="sm:mr-auto" disabled={remove.isPending} onClick={() => remove.mutate(undefined)}>
            <Trash2 /> Delete
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid || blocked || (repeats && !throughOk) || save.isPending || scan.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />} Save
        </Button>
      </DialogFooter>
    </form>
  )
}
