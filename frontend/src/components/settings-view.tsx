import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FileSpreadsheet, Loader2, Lock, LockOpen, Pencil, Plus } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { KindIcon } from "@/components/kind-icon"
import { ServiceDialog } from "@/components/service-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { UnlockForm } from "@/components/unlock-form"
import { useAuth, useChange } from "@/hooks/use-data"
import { api, type Overview, type Service } from "@/lib/api"
import { formatMoney, formatMonth } from "@/lib/format"

export function SettingsView({ data }: { data: Overview }) {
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
      <ServicesCard data={data} />
      <SheetsCard data={data} />
      <CurrencyCard currency={data.currency} />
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
      <ServiceDialog target={editing} onClose={() => setEditing(null)} />
    </Card>
  )
}

function SheetsCard({ data }: { data: Overview }) {
  const { data: saved } = useQuery({ queryKey: ["sheets"], queryFn: api.sheets })
  const [text, setText] = useState<string | null>(null)
  const value = text ?? saved?.urls.join("\n") ?? ""
  const urls = value.split(/\s+/).filter(Boolean)
  const run = useChange(
    () => api.importSheets(urls),
    (r) =>
      toast.success(
        r.bills + r.usage + r.readings + r.plans
          ? `Added ${r.bills} bills, ${r.usage} months of usage, ${r.readings} meter readings and ${r.plans} sets of rates`
          : "Nothing new in the sheets",
      ),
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
        <Label htmlFor="sheets">Links, one per line</Label>
        <Textarea id="sheets" className="min-h-20 font-mono text-xs break-all" placeholder="https://docs.google.com/spreadsheets/d/…" value={value} onChange={(e) => setText(e.target.value)} />
        <Button disabled={!urls.length || run.isPending} onClick={() => run.mutate(undefined)}>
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
                <li key={`${k.service_id}-${k.month}`} className="tabular-nums">
                  {data.services.find((s) => s.id === k.service_id)?.name}, {formatMonth(k.month)}: {formatMoney(k.amount, data.currency)} here, {formatMoney(k.sheet, data.currency)} in the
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

function CurrencyCard({ currency }: { currency: string }) {
  const [value, setValue] = useState(currency)
  const save = useChange(() => api.saveSettings({ currency: value.trim() }), () => toast.success("Saved"))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Currency</CardTitle>
      </CardHeader>
      <CardContent className="flex gap-2">
        <Input aria-label="Currency symbol" className="w-20" maxLength={4} value={value} onChange={(e) => setValue(e.target.value)} />
        <Button variant="outline" disabled={!value.trim() || value.trim() === currency || save.isPending} onClick={() => save.mutate(undefined)}>
          Save
        </Button>
      </CardContent>
    </Card>
  )
}
