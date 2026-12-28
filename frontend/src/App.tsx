import { Gauge, LayoutDashboard, Lock, Moon, ReceiptText, Settings, Sun } from "lucide-react"
import { useTheme } from "next-themes"
import { Tabs as TabsPrimitive } from "radix-ui"
import { Fragment, useEffect, useState } from "react"

import { BillDialog, type BillTarget } from "@/components/bill-dialog"
import { BillsView } from "@/components/bills-view"
import { DashboardView } from "@/components/dashboard-view"
import { Footer } from "@/components/footer"
import { SettingsView } from "@/components/settings-view"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { UnlockForm } from "@/components/unlock-form"
import { UsageView } from "@/components/usage-view"
import { useAuth, useHouseholds, useOverview } from "@/hooks/use-data"

const TABS = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "bills", label: "Bills", icon: ReceiptText },
  { id: "usage", label: "Usage", icon: Gauge },
  { id: "settings", label: "Settings", icon: Settings },
] as const
type Tab = (typeof TABS)[number]["id"]

function useHashTab(): [Tab, (t: Tab) => void] {
  const read = (): Tab => {
    const h = location.hash.replace("#", "")
    return TABS.some((t) => t.id === h) ? (h as Tab) : "dashboard"
  }
  const [tab, setTab] = useState<Tab>(read)
  useEffect(() => {
    const onHash = () => setTab(read())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  return [tab, (t) => (location.hash = t)]
}

/** Which household this browser shows; null for the first one. */
function useHousehold(): [number | null, (id: number | null) => void] {
  const [id, setId] = useState(() => Number(localStorage.getItem("household")) || null)
  return [
    id,
    (next) => {
      if (next) localStorage.setItem("household", String(next))
      else localStorage.removeItem("household")
      setId(next)
    },
  ]
}

export default function App() {
  const [tab, setTab] = useHashTab()
  const [bill, setBill] = useState<BillTarget | null>(null)
  const { data: auth } = useAuth()
  const [household, setHousehold] = useHousehold()
  const { data, error } = useOverview(household)
  const { data: households = [] } = useHouseholds()
  const { resolvedTheme, setTheme } = useTheme()
  const locked = !!auth?.required && !auth.authenticated
  const iconFor = (id: Tab, icon: typeof Settings) => (id === "settings" && locked ? Lock : icon)

  if (auth?.private && locked)
    return (
      <div className="flex min-h-svh items-center justify-center p-4">
        <div className="flex w-full max-w-xs flex-col items-center gap-6">
          <img src="/favicon.svg" alt="" className="size-16" />
          <h1 className="text-xl font-semibold">Jarvis</h1>
          <UnlockForm />
        </div>
      </div>
    )

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="min-h-svh gap-0">
      <header className="sticky top-0 z-20 border-b bg-background/80 pt-[env(safe-area-inset-top)] backdrop-blur">
        <div className="mx-auto flex h-14 max-w-screen-2xl items-center gap-6 px-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <a
              href="#dashboard"
              aria-label="Jarvis: go to the dashboard"
              className="flex items-center gap-2 rounded-md font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <img src="/favicon.svg" alt="" className="size-7" /> Jarvis
            </a>
            {households.length > 1 && (
              <Select value={String(data?.household.id ?? household ?? households[0].id)} onValueChange={(v) => setHousehold(Number(v))}>
                <SelectTrigger size="sm" aria-label="Household" className="max-w-48 min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {households.map((h) => (
                    <SelectItem key={h.id} value={String(h.id)}>
                      {h.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <TabsList className="hidden md:inline-flex">
            {TABS.map(({ id, label, icon }) => {
              const Icon = iconFor(id, icon)
              return (
                <TabsTrigger key={id} value={id} className="px-3">
                  <Icon /> {label}
                </TabsTrigger>
              )
            })}
          </TabsList>
          <div className="flex justify-end md:flex-1">
            <Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
              {resolvedTheme === "dark" ? <Sun /> : <Moon />}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-screen-2xl px-3 py-4 sm:px-4 sm:py-6">
        {data ? (
          // keyed, so a year or service picked in one household doesn't carry over to the next
          <Fragment key={data.household.id}>
            <TabsContent value="dashboard">
              <DashboardView data={data} onAdd={setBill} onNavigate={setTab} />
            </TabsContent>
            <TabsContent value="bills">
              <BillsView data={data} onAdd={setBill} />
            </TabsContent>
            <TabsContent value="usage">
              <UsageView data={data} />
            </TabsContent>
            <TabsContent value="settings">
              <SettingsView data={data} onSwitch={setHousehold} />
            </TabsContent>
            <BillDialog data={data} target={bill} onClose={() => setBill(null)} />
          </Fragment>
        ) : error ? (
          <p role="alert" className="p-12 text-center text-muted-foreground">
            Couldn’t load the dashboard: {error.message}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-80 rounded-xl" />
          </div>
        )}
      </main>

      {/* on phones, leave room for the bottom navigation */}
      <Footer className="mt-auto pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0" />

      <TabsPrimitive.List
        aria-label="Sections"
        className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-4 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {TABS.map(({ id, label, icon }) => {
          const Icon = iconFor(id, icon)
          return (
            <TabsPrimitive.Trigger
              key={id}
              value={id}
              className="flex flex-col items-center gap-1 py-2 text-[11px] font-medium text-muted-foreground transition-colors data-[state=active]:text-foreground"
            >
              <span className="flex h-7 w-12 items-center justify-center rounded-full transition-colors [[data-state=active]_&]:bg-muted">
                <Icon className="size-5" />
              </span>
              {label}
            </TabsPrimitive.Trigger>
          )
        })}
      </TabsPrimitive.List>
    </Tabs>
  )
}
