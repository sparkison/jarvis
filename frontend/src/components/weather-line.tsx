import { useQuery } from "@tanstack/react-query"
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, type LucideIcon, Moon, Sun } from "lucide-react"

import { api, type Household } from "@/lib/api"
import { formatNumber } from "@/lib/format"

/** WMO weather codes, which Open-Meteo reports */
function describe(code: number, day = true): [LucideIcon, string] {
  if (code === 0) return [day ? Sun : Moon, "Clear"]
  if (code <= 2) return [day ? CloudSun : CloudMoon, "Partly cloudy"]
  if (code === 3) return [Cloud, "Overcast"]
  if (code <= 48) return [CloudFog, "Fog"]
  if (code <= 57) return [CloudDrizzle, "Drizzle"]
  if (code <= 67 || (code >= 80 && code <= 82)) return [CloudRain, "Rain"]
  if (code <= 86) return [CloudSnow, "Snow"]
  return [CloudLightning, "Thunderstorms"]
}

/** Weather where the household is. Nothing without a town, and nothing while the service can't be reached. */
export function WeatherLine({ household }: { household: Household }) {
  const { data } = useQuery({
    queryKey: ["weather", household.id, household.place],
    queryFn: () => api.weather(household.id),
    enabled: !!household.place,
    staleTime: 30 * 60_000,
    refetchInterval: 30 * 60_000,
  })
  if (!household.place || !data) return null
  const [Icon, now] = describe(data.code, data.is_day)
  const degrees = (t: number) => `${Math.round(t)}°`
  const wet = (amount: number) => (amount ? `${formatNumber(amount, data.wet_unit === "in" ? 2 : 0)} ${data.wet_unit}` : "none")
  return (
    <section aria-label={`Weather in ${household.place.name}`} className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl bg-card px-4 py-3 text-sm ring-1 ring-foreground/10">
      <div className="flex items-center gap-2">
        <Icon className="size-5 text-muted-foreground" aria-hidden />
        <span className="text-lg font-semibold">{degrees(data.temperature)}</span>
        <span>
          {now} in {household.place.name}
        </span>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {data.days.map((d, i) => {
          const [DayIcon, text] = describe(d.code)
          const name = i === 0 ? "Today" : new Date(`${d.date}T00:00`).toLocaleDateString("en-US", { weekday: "short" })
          return (
            <li key={d.date} className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{name}</span>
              <DayIcon className="size-4 text-muted-foreground" aria-label={text} />
              {degrees(d.high)} <span className="text-muted-foreground">{degrees(d.low)}</span>
            </li>
          )
        })}
      </ul>
      {/* what the lawn got, and is about to get */}
      <span className="text-muted-foreground">
        Rain or snow: {wet(data.wet_past)} in 7 days, {wet(data.wet_ahead)} expected by {new Date(`${data.days.at(-1)!.date}T00:00`).toLocaleDateString("en-US", { weekday: "short" })}
      </span>
      <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" className="text-xs text-muted-foreground underline-offset-4 hover:underline sm:ml-auto">
        Open-Meteo
      </a>
    </section>
  )
}
