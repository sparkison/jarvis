import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

export function Stat({ icon: Icon, label, value, detail, onClick }: { icon: LucideIcon; label: string; value: string; detail: ReactNode; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div"
  return (
    <Tag
      type={onClick && "button"}
      onClick={onClick}
      className={cn(
        "flex flex-col gap-2 rounded-xl bg-card p-4 text-left ring-1 ring-foreground/10 outline-none",
        onClick && "transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      <span className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
        <Icon className="size-4 shrink-0" /> {label}
      </span>
      <span className="text-2xl font-semibold">{value}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </Tag>
  )
}
