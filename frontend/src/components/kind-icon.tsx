import { Droplets, Flame, type LucideIcon, Package, ShieldCheck, ShoppingCart, Trash2, Wifi, Zap } from "lucide-react"

import type { Kind } from "@/lib/api"
import { cn } from "@/lib/utils"

const ICONS: Record<Kind, LucideIcon> = {
  water: Droplets,
  gas: Flame,
  trash: Trash2,
  electricity: Zap,
  internet: Wifi,
  groceries: ShoppingCart,
  insurance: ShieldCheck,
  other: Package,
}

export function KindIcon({ kind, className }: { kind: Kind; className?: string }) {
  const Icon = ICONS[kind]
  return <Icon className={cn("size-4 shrink-0", className)} style={{ color: `var(--kind-${kind})` }} aria-hidden />
}
