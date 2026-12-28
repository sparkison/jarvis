import { type ReactNode, useId } from "react"

import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { monthName } from "@/lib/format"
import { cn } from "@/lib/utils"

export function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string
  hint?: ReactNode
  className?: string
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"))

/** Safari and Firefox have no month picker for <input type="month">. */
export function MonthInput({ id, value, onChange }: { id: string; value: string; onChange: (month: string) => void }) {
  const [year, month] = value.split("-")
  return (
    <div className="flex gap-2">
      <Select value={month} onValueChange={(m) => onChange(`${year}-${m}`)}>
        <SelectTrigger id={id} className="flex-1">
          <SelectValue placeholder="Month" />
        </SelectTrigger>
        <SelectContent>
          {MONTHS.map((m) => (
            <SelectItem key={m} value={m}>
              {monthName(`2026-${m}`, "long")}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        aria-label="Year"
        inputMode="numeric"
        maxLength={4}
        className="w-18"
        placeholder="Year"
        value={year}
        onChange={(e) => onChange(`${e.target.value.replace(/\D/g, "")}-${month}`)}
      />
    </div>
  )
}
