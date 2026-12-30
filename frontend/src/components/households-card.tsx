import { useMutation } from "@tanstack/react-query"
import { House, Loader2, MapPin, Pencil, Plus, Search, X } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Field } from "@/components/field"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useChange, useHouseholds } from "@/hooks/use-data"
import { api, type Household, type Place } from "@/lib/api"

const placeName = (p: Place) => [p.name, p.region].filter(Boolean).join(", ")

export function HouseholdsCard({ current, onSwitch }: { current: number; onSwitch: (household: number | null) => void }) {
  const { data: households = [] } = useHouseholds()
  const [editing, setEditing] = useState<Household | "new" | null>(null)
  const several = households.length > 1
  return (
    <Card>
      <CardHeader>
        <CardTitle>{several ? "Households" : "Household"}</CardTitle>
        <CardDescription>{several ? "Each has its own services, bills, rates and meter" : "Its name, town and currency"}</CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus /> Add another
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {households.map((h) => (
            <li key={h.id} className="flex items-center gap-3 py-2">
              <House className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 font-medium">
                  {h.name} {several && h.id === current && <Badge variant="outline">showing</Badge>}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {[h.description, h.place && placeName(h.place)].filter(Boolean).join(" · ") || "No description or town yet"}
                </div>
              </div>
              {h.id !== current && (
                <Button variant="ghost" size="sm" onClick={() => onSwitch(h.id)}>
                  Show
                </Button>
              )}
              <Button variant="ghost" size="icon-sm" aria-label={`Edit ${h.name}`} onClick={() => setEditing(h)}>
                <Pencil />
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-md">
          {editing && (
            <HouseholdForm
              household={editing === "new" ? null : editing}
              removable={several}
              onSaved={(id) => {
                setEditing(null)
                if (editing === "new") onSwitch(id)
              }}
              onRemoved={(id) => {
                setEditing(null)
                if (id === current) onSwitch(null)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function HouseholdForm({
  household,
  removable,
  onSaved,
  onRemoved,
}: {
  household: Household | null
  removable: boolean
  onSaved: (id: number) => void
  onRemoved: (id: number) => void
}) {
  const [h, setH] = useState<Omit<Household, "id">>(household ?? { name: "", description: "", currency: "$", place: null })
  const set = (changes: Partial<Household>) => setH((old) => ({ ...old, ...changes }))
  const [removing, setRemoving] = useState(false)
  const [typed, setTyped] = useState("")
  const save = useChange(() => api.saveHousehold({ name: h.name, description: h.description, currency: h.currency, place: h.place, id: household?.id }), onSaved)
  const remove = useChange(() => api.deleteHousehold(household!.id), () => {
    toast.success(`${household!.name} deleted`)
    onRemoved(household!.id)
  })

  if (removing && household)
    return (
      <form
        className="contents"
        onSubmit={(e) => {
          e.preventDefault()
          if (typed.trim() === household.name) remove.mutate(undefined)
        }}
      >
        <DialogHeader>
          <DialogTitle>Delete {household.name}?</DialogTitle>
          <DialogDescription>All its bills, attached files, usage, rates and meter readings are deleted with it. This can’t be undone.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field label={`Type “${household.name}” to confirm`}>{(id) => <Input id={id} autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />}</Field>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setRemoving(false)}>
            Keep it
          </Button>
          <Button type="submit" variant="destructive" disabled={typed.trim() !== household.name || remove.isPending}>
            Delete everything
          </Button>
        </DialogFooter>
      </form>
    )

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        if (h.name.trim() && h.currency.trim()) save.mutate(undefined)
      }}
    >
      <DialogHeader>
        <DialogTitle>{household ? `Edit ${household.name}` : "Add a household"}</DialogTitle>
        <DialogDescription>{household ? "Shown at the top of the dashboard." : "It starts with the usual services and no bills."}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Field label="Name" hint="An address, or something like “Mom’s house”.">
          {(id) => <Input id={id} maxLength={200} value={h.name} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <Field label="Description">{(id) => <Input id={id} maxLength={200} placeholder="Optional" value={h.description} onChange={(e) => set({ description: e.target.value })} />}</Field>
        <PlaceField place={h.place} onChange={(place) => set({ place })} />
        <Field label="Currency symbol">{(id) => <Input id={id} className="w-20" maxLength={4} value={h.currency} onChange={(e) => set({ currency: e.target.value })} />}</Field>
      </DialogBody>
      <DialogFooter>
        {household && removable && (
          <Button type="button" variant="destructive" className="sm:mr-auto" onClick={() => setRemoving(true)}>
            Delete…
          </Button>
        )}
        <Button type="submit" disabled={!h.name.trim() || !h.currency.trim() || save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}

function PlaceField({ place, onChange }: { place: Place | null; onChange: (p: Place | null) => void }) {
  const [q, setQ] = useState("")
  const search = useMutation({ mutationFn: api.places, onError: (e) => toast.error(e.message) })
  const go = () => q.trim().length > 1 && search.mutate(q.trim())
  if (place)
    return (
      <Field label="Town, for the weather">
        {(id) => (
          <div id={id} className="flex items-center gap-2 text-sm">
            <MapPin className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{placeName(place)}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove the town" onClick={() => onChange(null)}>
              <X />
            </Button>
          </div>
        )}
      </Field>
    )
  return (
    <div className="flex flex-col gap-2">
      <Field label="Town, for the weather" hint="Optional. Only this is sent to the weather service, Open-Meteo.">
        {(id) => (
          <div className="flex gap-2">
            <Input
              id={id}
              placeholder="Town or ZIP code"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return
                e.preventDefault() // look it up, rather than save the form
                go()
              }}
            />
            <Button type="button" variant="outline" disabled={q.trim().length < 2 || search.isPending} onClick={go}>
              {search.isPending ? <Loader2 className="animate-spin" /> : <Search />} Find
            </Button>
          </div>
        )}
      </Field>
      {search.data && (
        <ul aria-label="Towns found" className="max-h-44 overflow-y-auto rounded-lg border p-1">
          {search.data.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">No town found. Try the ZIP code, or “Town, State”.</li>}
          {search.data.map((p) => (
            <li key={`${p.latitude},${p.longitude}`}>
              <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => onChange(p)}>
                {placeName(p)}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
