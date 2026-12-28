import { KindIcon } from "@/components/kind-icon"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { Overview, Service } from "@/lib/api"
import { explainChange, pricedPer, priceUnit } from "@/lib/costs"
import { formatChange, formatNumber, formatPrice, formatSigned, formatUsage } from "@/lib/format"

/** Whether a year cost more because more was used, or because it was dearer. */
export function WhyItChanged({ data, services, year, others, last }: { data: Overview; services: Service[]; year: number; others: number[]; last: number }) {
  const counted = services.filter((s) => s.unit && data.bills.some((b) => b.service_id === s.id && b.month.startsWith(`${year}-`)))
  if (!counted.length || !others.length) return null
  const rows = counted.flatMap((s) => others.flatMap((y) => {
    const e = explainChange(data, s, year, y, last)
    return e ? [{ ...e, year: y }] : []
  }))
  const without = counted.filter((s) => !rows.some((r) => r.service.id === s.id))
  const { currency } = data

  return (
    <Card>
      <CardHeader>
        <CardTitle>More use, or higher prices?</CardTitle>
        <CardDescription>What the difference in cost comes from, over the months both years have usage for</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {rows.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{year} against</TableHead>
                <TableHead className="text-right">Cost</TableHead>
                <TableHead className="text-right">From usage</TableHead>
                <TableHead className="text-right">From price</TableHead>
                <TableHead className="text-right">Used</TableHead>
                <TableHead className="text-right">Average price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const per = pricedPer(data, r.service)
                const [now, before] = [r.now, r.before].map((x) => (x.cost / x.used) * per)
                return (
                  <TableRow key={`${r.service.id}-${r.year}`}>
                    <TableCell>
                      <span className="flex items-center gap-2 font-medium">
                        <KindIcon kind={r.service.kind} /> {r.service.name}, {r.year}
                      </span>
                      <Small>{r.months === 1 ? "1 month" : `${r.months} months`}</Small>
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatSigned(r.now.cost - r.before.cost, currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatSigned(r.fromUsage, currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatSigned(r.fromPrice, currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatChange(r.now.used, r.before.used)}
                      <Small>
                        {formatNumber(r.before.used)} → {formatUsage(r.now.used, r.service.unit)}
                      </Small>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatChange(now, before)}
                      <Small>
                        {formatPrice(before, currency)} → {formatPrice(now, currency)} per {priceUnit(data, r.service)}
                      </Small>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {without.length > 0 && (
            <p>
              Not enough usage yet for {without.map((s) => `${s.name.toLowerCase()} (${s.unit})`).join(", ")}. Add it to the same month’s bill in both years: select an amount in
              the table view.
            </p>
          )}
          {rows.some((r) => !r.byRates) && (
            <p>
              {[...new Set(rows.filter((r) => !r.byRates).map((r) => r.service.name))].join(", ")}: without its rates on the Usage tab, this goes by the average price, so fixed fees
              count as price.
            </p>
          )}
          {rows.some((r) => r.estimated) && <p>Some usage is worked out from the bills and the rates.</p>}
        </div>
      </CardContent>
    </Card>
  )
}

const Small = ({ children }: { children: React.ReactNode }) => <span className="block text-xs font-normal text-muted-foreground">{children}</span>
