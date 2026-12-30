import { useState } from "react"

import { Field } from "@/components/field"
import { KindIcon } from "@/components/kind-icon"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useChange } from "@/hooks/use-data"
import { api, type Kind, KINDS, type Service } from "@/lib/api"

export function ServiceDialog({ household, target, onClose }: { household: number; target: Service | "new" | null; onClose: () => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">{target && <ServiceForm household={household} service={target === "new" ? null : target} onClose={onClose} />}</DialogContent>
    </Dialog>
  )
}

const LAGS = ["The month it’s used", "The month after", "Two months after", "Three months after"]

function ServiceForm({ household, service, onClose }: { household: number; service: Service | null; onClose: () => void }) {
  const [s, setS] = useState<Omit<Service, "id">>(
    service ?? { name: "", kind: "other", provider: "", unit: "", lag: 0, utility: true, active: true },
  )
  const set = (changes: Partial<Service>) => setS((old) => ({ ...old, ...changes }))
  const save = useChange(() => api.saveService(household, { ...s, id: service?.id }), onClose)
  const remove = useChange(() => api.deleteService(service!.id), onClose)
  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        if (s.name.trim()) save.mutate(undefined)
      }}
    >
      <DialogHeader>
        <DialogTitle>{service ? `Edit ${service.name}` : "Add a service"}</DialogTitle>
        <DialogDescription>Leave the unit empty for flat fees like trash or internet.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Name">{(id) => <Input id={id} value={s.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
          <Field label="Kind">
            {(id) => (
              <Select value={s.kind} onValueChange={(k) => set({ kind: k as Kind })}>
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KINDS.map((k) => (
                    <SelectItem key={k} value={k} className="capitalize">
                      <KindIcon kind={k} /> {k}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <Field label="Provider" hint="As printed on the bill, so scans are matched to it.">
            {(id) => <Input id={id} value={s.provider} onChange={(e) => set({ provider: e.target.value })} />}
          </Field>
          <Field label="Unit" hint="kWh, gal, therms, m³…">
            {(id) => <Input id={id} maxLength={12} value={s.unit} onChange={(e) => set({ unit: e.target.value })} />}
          </Field>
          {s.unit && (
            <Field label="The bill counts in" className="col-span-2">
              {(id) => (
                <Select value={String(s.lag)} onValueChange={(v) => set({ lag: Number(v) })}>
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LAGS.map((label, i) => (
                      <SelectItem key={label} value={String(i)}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          )}
        </div>
        <Label className="font-normal">
          <Switch checked={s.utility} onCheckedChange={(utility) => set({ utility })} /> Count as a utility
        </Label>
        <Label className="font-normal">
          <Switch checked={!s.active} onCheckedChange={(hidden) => set({ active: !hidden })} /> Hide: no longer paid, but keep its history
        </Label>
      </DialogBody>
      <DialogFooter>
        {service && (
          <Button type="button" variant="destructive" className="sm:mr-auto" disabled={remove.isPending} onClick={() => remove.mutate(undefined)}>
            Delete
          </Button>
        )}
        <Button type="submit" disabled={!s.name.trim() || save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
