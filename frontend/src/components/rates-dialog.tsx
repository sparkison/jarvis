import { Plus, Trash2, X } from "lucide-react"
import { useState } from "react"
import { parseNumber, validMonth } from "@/lib/input"

import { Field, MonthInput } from "@/components/field"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useChange } from "@/hooks/use-data"
import { api, type Overview, type Plan, type Service } from "@/lib/api"
import { costOf, type Rates } from "@/lib/costs"
import { formatMoney, formatNumber } from "@/lib/format"

/** `plan` is the one to edit, or for new rates the one to start from */
export type RatesTarget = { plan?: Plan; isNew: boolean }

export function RatesDialog({ data, service, target, onClose }: { data: Overview; service: Service; target: RatesTarget | null; onClose: () => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {target && <RatesForm data={data} service={service} target={target} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

type Row = { key: number; a: string; b: string }
let keys = 0
const row = (a: string | number | null = "", b: string | number = ""): Row => ({ key: ++keys, a: a == null ? "" : String(a), b: String(b) })

function RatesForm({ data, service, target: { plan, isNew }, onClose }: { data: Overview; service: Service; target: RatesTarget; onClose: () => void }) {
  const [starts, setStarts] = useState(isNew || !plan ? data.today.slice(0, 7) : plan.starts)
  const [name, setName] = useState(isNew ? "" : (plan?.name ?? ""))
  const [per, setPer] = useState(String(plan?.per ?? (service.unit === "gal" ? 1000 : 1)))
  const [fees, setFees] = useState(() => plan?.fees.map((f) => row(f.name, f.amount)) ?? [row("Base fee", "")])
  const [tiers, setTiers] = useState(() => plan?.tiers.map((t) => row(t.up_to, t.rate)) ?? [row()])

  const rates: Rates = {
    per: Number(per),
    fees: fees.filter((f) => f.a.trim() || f.b.trim()).map((f) => ({ name: f.a.trim(), amount: parseNumber(f.b) ?? NaN })),
    // the last tier never has a limit
    tiers: tiers.map((t, i) => ({ up_to: i === tiers.length - 1 ? null : (parseNumber(t.a) ?? NaN), rate: parseNumber(t.b) ?? NaN })),
  }
  const problem = rates.fees.some((f) => !f.name || Number.isNaN(f.amount))
    ? "Every fee needs a name and an amount."
    : rates.tiers.some((t) => Number.isNaN(t.rate) || t.rate < 0)
      ? "Every tier needs a price. Use 0 for an included one."
      : rates.tiers.some((t, i) => t.up_to != null && !(t.up_to > (rates.tiers[i - 1]?.up_to ?? 0)))
        ? "Each tier has to end higher than the one before it."
        : null

  const save = useChange(() => api.savePlan({ id: isNew ? undefined : plan?.id, service_id: service.id, name, starts, ...rates }), onClose)
  const remove = useChange(() => api.deletePlan(plan!.id), onClose)
  const change = (set: typeof setFees, key: number, field: "a" | "b", value: string) =>
    set((rows) => rows.map((r) => (r.key === key ? { ...r, [field]: value } : r)))
  const drop = (set: typeof setFees, key: number) => set((rows) => rows.filter((r) => r.key !== key))
  const samples = service.unit === "gal" ? [5000, 15000, 30000] : [500, 1000, 1500]

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        if (!problem && validMonth(starts)) save.mutate(undefined)
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {isNew ? "New" : "Edit"} {service.name.toLowerCase()} rates
        </DialogTitle>
        <DialogDescription>Earlier rates stay in place for the months before these start.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="From usage in">{(id) => <MonthInput id={id} value={starts} onChange={setStarts} />}</Field>
          <Field label="Prices are per">
            {(id) => (
              <Select value={per} onValueChange={setPer}>
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[...new Set(["1", "100", "748", "1000", per])].map((p) => (
                    <SelectItem key={p} value={p}>
                      {formatNumber(Number(p))} {service.unit}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </div>
        <Field label="Name" hint="Optional.">
          {(id) => <Input id={id} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />}
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Usage</legend>
          {tiers.map((t, i) => {
            const last = i === tiers.length - 1
            return (
              <div key={t.key} className="flex items-center gap-2">
                {last ? (
                  <span className="flex-1 px-1 text-muted-foreground">{tiers.length > 1 ? "Everything above" : "All usage"}</span>
                ) : (
                  <Input className="flex-1" inputMode="numeric" aria-label={`Tier ${i + 1} up to, in ${service.unit}`} placeholder={`Up to … ${service.unit}`} value={t.a} onChange={(e) => change(setTiers, t.key, "a", e.target.value)} />
                )}
                <Input className="w-28" inputMode="decimal" aria-label={`Tier ${i + 1} price`} placeholder="0.00" value={t.b} onChange={(e) => change(setTiers, t.key, "b", e.target.value)} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove tier ${i + 1}`} disabled={tiers.length === 1} onClick={() => drop(setTiers, t.key)}>
                  <X />
                </Button>
              </div>
            )
          })}
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setTiers((rows) => [...rows.slice(0, -1), row(), rows.at(-1)!])}>
            <Plus /> Add a tier
          </Button>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Fixed, every month</legend>
          {fees.map((f, i) => (
            <div key={f.key} className="flex items-center gap-2">
              <Input className="flex-1" aria-label={`Fee ${i + 1} name`} placeholder="Name" value={f.a} onChange={(e) => change(setFees, f.key, "a", e.target.value)} />
              <Input className="w-28" inputMode="decimal" aria-label={`Fee ${i + 1} amount`} placeholder="0.00" value={f.b} onChange={(e) => change(setFees, f.key, "b", e.target.value)} />
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove fee ${i + 1}`} onClick={() => drop(setFees, f.key)}>
                <X />
              </Button>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setFees((rows) => [...rows, row()])}>
            <Plus /> Add a fee
          </Button>
        </fieldset>

        <p className="rounded-lg bg-muted/50 p-3 text-muted-foreground" aria-live="polite">
          {problem ?? samples.map((n) => `${formatNumber(n)} ${service.unit}: ${formatMoney(costOf(rates, n), data.currency)}`).join(" · ")}
        </p>
      </DialogBody>
      <DialogFooter>
        {!isNew && plan && (
          <Button type="button" variant="destructive" className="sm:mr-auto" disabled={remove.isPending} onClick={() => remove.mutate(undefined)}>
            <Trash2 /> Delete
          </Button>
        )}
        <Button type="submit" disabled={!!problem || !validMonth(starts) || save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
