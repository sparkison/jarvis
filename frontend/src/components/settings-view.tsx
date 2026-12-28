import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FileSpreadsheet, Loader2, Lock, LockOpen, Pencil, Plus } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Field } from "@/components/field"
import { HouseholdsCard } from "@/components/households-card"
import { KindIcon } from "@/components/kind-icon"
import { ServiceDialog } from "@/components/service-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { UnlockForm } from "@/components/unlock-form"
import { useAuth, useChange, useHouseholds } from "@/hooks/use-data"
import { api, type Overview, type Service } from "@/lib/api"
import { formatMoney, formatMonth } from "@/lib/format"

export function SettingsView({ data, onSwitch }: { data: Overview; onSwitch: (household: number | null) => void }) {
  const qc = useQueryClient()
  const { data: auth } = useAuth()
  const lock = useMutation({ mutationFn: api.lock, onSuccess: (s) => qc.setQueryData(["auth"], s) })
  if (!auth) return null
  if (auth.required && !auth.authenticated)
    return (
      <Card className="mx-auto w-full max-w-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Lock className="size-4" /> Editing is locked
          </CardTitle>
          <CardDescription>Enter the password to add bills or change settings.</CardDescription>
        </CardHeader>
        <CardContent>
          <UnlockForm />
        </CardContent>
      </Card>
    )
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      {auth.required && (
        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-2 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            <LockOpen className="size-4 shrink-0" /> Editing is unlocked in this browser.
          </span>
          <Button variant="outline" size="sm" onClick={() => lock.mutate()}>
            <Lock /> Lock
          </Button>
        </div>
      )}
      <HouseholdsCard current={data.household.id} onSwitch={onSwitch} />
      <ServicesCard data={data} />
      <SheetsCard data={data} onSwitch={onSwitch} />
    </div>
  )
}

function ServicesCard({ data }: { data: Overview }) {
  const [editing, setEditing] = useState<Service | "new" | null>(null)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Services</CardTitle>
        <CardDescription>What you pay for, and who bills it</CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus /> Add
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {data.services.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2">
              <KindIcon kind={s.kind} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 font-medium">
                  {s.name} {!s.active && <Badge variant="outline">hidden</Badge>}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {[s.provider, s.unit && `counted in ${s.unit}`, s.lag && `billed ${s.lag} month${s.lag > 1 ? "s" : ""} later`, !s.utility && "not a utility"].filter(Boolean).join(" · ") || "No details"}
                </div>
              </div>
              <Button variant="ghost" size="icon-sm" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                <Pencil />
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
      <ServiceDialog household={data.household.id} target={editing} onClose={() => setEditing(null)} />
    </Card>
  )
}

function SheetsCard({ data, onSwitch }: { data: Overview; onSwitch: (household: number) => void }) {
  const { data: households = [data.household] } = useHouseholds()
  const [into, setInto] = useState<number | "new">(data.household.id)
  const [newName, setNewName] = useState("")
  const [text, setText] = useState<string | null>(null)
  const target = households.find((h) => h.id === into)
  const { data: saved } = useQuery({ queryKey: ["sheets", into], queryFn: () => api.sheets(into as number), enabled: into !== "new" })
  const value = text ?? saved?.urls.join("\n") ?? ""
  const urls = value.split(/\s+/).filter(Boolean)
  const run = useChange(
    () => api.importSheets(into === "new" ? { new_household: newName.trim() } : { household_id: into }, urls),
    (r) => {
      toast.success(
        r.bills + r.usage + r.readings + r.plans
          ? `Added ${r.bills} bills, ${r.usage} months of usage, ${r.readings} meter readings and ${r.plans} sets of rates`
          : "Nothing new in the sheets",
        // whose they are is said by offering to go there
        r.household_id === data.household.id ? undefined : { action: { label: `Open ${target?.name ?? newName.trim()}`, onClick: () => onSwitch(r.household_id) } },
      )
      setInto(r.household_id) // a new one is no longer new
      setText(null)
    },
  )
  const kept = run.data?.kept ?? []
  return (
    <Card>
      <CardHeader>
        <CardTitle>Import from Google Sheets</CardTitle>
        <CardDescription>
          Yearly tabs of bills and monthly tabs of meter readings. Share them as “anyone with the link can view”. Import again whenever you like: it
          only adds what’s missing here, and never changes what Jarvis already has.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <div className="grid w-full gap-4 sm:grid-cols-2">
          <Field label="Import into">
            {(id) => (
              <Select
                value={String(into)}
                onValueChange={(v) => {
                  setInto(v === "new" ? "new" : Number(v))
                  setText(null)
                  run.reset()
                }}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {households.map((h) => (
                    <SelectItem key={h.id} value={String(h.id)}>
                      {h.name}
                    </SelectItem>
                  ))}
                  <SelectSeparator />
                  <SelectItem value="new">A new household…</SelectItem>
                </SelectContent>
              </Select>
            )}
          </Field>
          {into === "new" && <Field label="Its name">{(id) => <Input id={id} autoFocus maxLength={200} value={newName} onChange={(e) => setNewName(e.target.value)} />}</Field>}
        </div>
        <Label htmlFor="sheets">Links, one per line</Label>
        <Textarea id="sheets" className="min-h-20 font-mono text-xs break-all" placeholder="https://docs.google.com/spreadsheets/d/…" value={value} onChange={(e) => setText(e.target.value)} />
        <Button disabled={!urls.length || (into === "new" && !newName.trim()) || run.isPending} onClick={() => run.mutate(undefined)}>
          {run.isPending ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} {run.isPending ? "Importing…" : saved?.urls.length ? "Import what’s new" : "Import"}
        </Button>
        {kept.length > 0 && (
          <div role="status" className="w-full rounded-lg border p-3 text-sm">
            <p>
              {kept.length === 1 ? "One bill is" : `${kept.length} bills are`} different in the sheet. Jarvis kept its own amounts; edit them on the Bills tab
              if the sheet is right.
            </p>
            <ul className="mt-2 max-h-48 overflow-y-auto text-xs text-muted-foreground">
              {kept.map((k) => (
                <li key={`${k.service}-${k.month}`} className="tabular-nums">
                  {k.service}, {formatMonth(k.month)}: {formatMoney(k.amount, target?.currency ?? data.currency)} here, {formatMoney(k.sheet, target?.currency ?? data.currency)} in the
                  sheet
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
