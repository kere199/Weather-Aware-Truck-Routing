import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { ApiError, api } from './client'
import type { TripPlan, TripPlanRequest } from './types'

export function usePlanTrip() {
  return useMutation<TripPlan, Error, TripPlanRequest>({
    mutationFn: api.planTrip,
    retry: false,
  })
}

/** The weather service allows a fixed number of lookups per minute; wait out that window. */
const INCOMPLETE_RETRY_MS = 65_000
const MAX_INCOMPLETE_RETRIES = 5

/** Heatmap for a plan. While cells are missing it is asked for again, a few times. A 410 (plan expired server-side) calls `onExpired` once. */
export function useHeatmap(planId: string | undefined, onExpired: () => void) {
  const query = useQuery({
    queryKey: ['heatmap', planId],
    queryFn: ({ signal }) => api.heatmap(planId as string, signal),
    enabled: Boolean(planId),
    staleTime: 10 * 60_000,
    refetchInterval: ({ state }) =>
      state.data?.complete === false && state.dataUpdateCount <= MAX_INCOMPLETE_RETRIES
        ? INCOMPLETE_RETRY_MS
        : false,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  })
  const expired = query.error instanceof ApiError && query.error.status === 410
  useEffect(() => {
    if (expired) onExpired()
  }, [expired, onExpired])
  return query
}

export function usePlaceSuggestions(text: string) {
  const debounced = useDebounced(text.trim(), 250)
  const query = useQuery({
    queryKey: ['places', debounced.toLowerCase()],
    queryFn: ({ signal }) => api.suggestPlaces(debounced, signal),
    enabled: debounced.length >= 2,
    staleTime: 60 * 60_000,
    retry: false,
  })
  // Typing counts as searching too: until the debounce settles there is no answer to show yet.
  return {
    suggestions: query.data ?? [],
    isError: query.isError,
    isSearching: text.trim() !== debounced || query.isFetching,
  }
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}
