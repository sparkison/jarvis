import { useState } from "react"
import { parseNumber } from "@/lib/input"

import { DatePicker } from "@/components/date-picker"
import { Field } from "@/components/field"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useChange } from "@/hooks/use-data"
import { api, type Overview, type Service } from "@/lib/api"
import { formatDay, formatNumber } from "@/lib/format"

export function ReadingDialog({ data, service, open, onClose }: { data: Overview; service: Service; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>{open && <ReadingForm data={data} service={service} onClose={onClose} />}</DialogContent>
    </Dialog>
  )
}

function ReadingForm({ data, service, onClose }: { data: Overview; service: Service; onClose: () => void }) {
  const readings = data.readings.filter((r) => r.service_id === service.id)
  const last = readings.at(-1)
  const [date, setDate] = useState(data.today)
  const [value, setValue] = useState("")
  const [start, setStart] = useState(!last)
  const amount = parseNumber(value)
  const before = readings.filter((r) => r.date < date).at(-1)
  const save = useChange(
    () => api.addReading({ service_id: service.id, date, value: amount!, cycle_start: start }),
    onClose,
  )
  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        if (amount != null && amount >= 0) save.mutate(undefined)
      }}
    >
      <DialogHeader>
        <DialogTitle>Meter reading</DialogTitle>
        <DialogDescription>
          {last ? `The last one was ${formatNumber(last.value)} ${service.unit} on ${formatDay(last.date)}.` : "The number on the meter’s counter."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Field label="Date">{(id) => <DatePicker id={id} today={data.today} value={date} onChange={setDate} />}</Field>
        <Field label={`Reading, in ${service.unit}`} hint={service.unit === "gal" ? "Whole gallons. If the meter shows thousands, 3083.65 is 3,083,650." : undefined}>
          {(id) => <Input id={id} inputMode="decimal" autoFocus value={value} onChange={(e) => setValue(e.target.value)} />}
        </Field>
        {amount != null && before && amount < before.value && (
          <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
            That’s lower than the reading before it. Is it in thousands?
          </p>
        )}
        <Label className="font-normal">
          <Switch checked={start} onCheckedChange={setStart} /> The bill was made up on this day
        </Label>
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={amount == null || !(amount >= 0) || save.isPending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
