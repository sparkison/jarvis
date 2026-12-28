import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { api } from "@/lib/api"

export const useOverview = (household: number | null) => useQuery({ queryKey: ["overview", household], queryFn: () => api.overview(household) })
export const useHouseholds = () => useQuery({ queryKey: ["households"], queryFn: api.households })
export const useAuth = () => useQuery({ queryKey: ["auth"], queryFn: api.auth })

/** A change to the data: refreshes everything after, and says so when it fails. */
export function useChange<V, R>(change: (v: V) => Promise<R>, onDone?: (r: R) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: change,
    onSuccess: async (r) => {
      await Promise.all(["overview", "households", "sheets"].map((key) => qc.invalidateQueries({ queryKey: [key] })))
      onDone?.(r)
    },
    onError: (e: Error) => toast.error(e.message),
  })
}
