import { useCallback, useEffect, useRef, useState } from 'react'

import { usePlanTrip } from '../../api/hooks'
import type { TripPlan, TripPlanRequest } from '../../api/types'
import { formatInZone } from '../../lib/time'
import {
  buildTripRequest,
  departureZone,
  draftKey,
  isTripLink,
  searchToDraft,
  tripToSearch,
} from '../../lib/trip'
import { draftSnapshot, emptyDraft, type TripDraft, useDraft } from '../../store/draft'
import { useUi } from '../../store/ui'

type HistoryMode = 'push' | 'replace' | 'none'

/** Plans seen in this session, reused when going Back/Forward. Kept well inside the server's
 * one-hour plan lifetime so the heatmap for a reused plan is still available. */
const PLAN_REUSE_MS = 30 * 60_000
const PLAN_CACHE_SIZE = 10

const movedDepartureNotice = (request: TripPlanRequest, draft: TripDraft) =>
  `The departure time had already passed, so this trip is planned for ${formatInZone(request.departure_time, departureZone(draft))}.`

/**
 * One planning session: run plans, keep the page URL in sync (shareable, survives refresh,
 * Back/Forward move between trips), and know whether the shown results still match the form.
 */
export function useTripSession() {
  const { mutate, reset: resetMutation, isPending, isError, error } = usePlanTrip()
  // The last successful plan. Kept here rather than read from the mutation, which clears its
  // data as soon as a new request starts: the old results stay on screen (dimmed) meanwhile.
  const [plan, setPlan] = useState<TripPlan | undefined>()
  /** Something about the current trip the user should know; stays until the next plan. */
  const [notice, setNotice] = useState<string | null>(null)
  const resetForPlan = useUi((s) => s.resetForPlan)
  const [plannedKey, setPlannedKey] = useState<string | null>(null)
  // The request behind the plan on screen (used to re-plan when the server's copy expires).
  const last = useRef<{ request: TripPlanRequest; draft: TripDraft } | null>(null)
  const currentKey = useDraft((s) => draftKey(s))

  const recent = useRef(new Map<string, { plan: TripPlan; at: number }>())

  const run = useCallback(
    (request: TripPlanRequest, draft: TripDraft, history: HistoryMode) => {
      const show = (p: TripPlan) => {
        last.current = { request, draft }
        setPlan(p)
        resetForPlan(p.recommendation.route_id, p.timeline_hours)
        setPlannedKey(draftKey(draft))
        const search = tripToSearch(draft, request)
        if (history === 'push' && window.location.search !== search)
          window.history.pushState(null, '', search)
        if (history === 'replace') window.history.replaceState(null, '', search)
      }
      const key = JSON.stringify(request)
      const hit = recent.current.get(key)
      if (hit && Date.now() - hit.at < PLAN_REUSE_MS && history !== 'none') {
        resetMutation() // an error from an earlier attempt no longer applies
        show(hit.plan) // instant, and costs no routing/weather quota
        return
      }
      mutate(request, {
        onSuccess: (p) => {
          recent.current.delete(key)
          // A plan with gaps is not kept, so asking for it again can fill them.
          if (p.complete) recent.current.set(key, { plan: p, at: Date.now() })
          if (recent.current.size > PLAN_CACHE_SIZE)
            recent.current.delete(recent.current.keys().next().value!)
          show(p)
        },
      })
    },
    [mutate, resetMutation, resetForPlan],
  )

  /** User submitted the form: plan, and add the trip to browser history. */
  const submit = useCallback(
    (request: TripPlanRequest, draft: TripDraft, departureMoved: boolean) => {
      setNotice(departureMoved ? movedDepartureNotice(request, draft) : null)
      run(request, draft, 'push')
    },
    [run],
  )

  const clear = useCallback(() => {
    useDraft.getState().reset()
    resetMutation()
    setNotice(null)
    setPlan(undefined)
    setPlannedKey(null)
    last.current = null
    useUi.getState().resetForPlan(null)
  }, [resetMutation])

  /** "New trip": empty form and map, and a clean URL (Back returns to the previous trip). */
  const newTrip = useCallback(() => {
    clear()
    if (window.location.search) window.history.pushState(null, '', window.location.pathname)
  }, [clear])

  // Restore from the URL on first load and whenever the user goes Back/Forward.
  const restored = useRef(false)
  useEffect(() => {
    const restore = () => {
      const draft = searchToDraft(window.location.search, emptyDraft())
      if (!draft) {
        clear()
        if (isTripLink(window.location.search)) {
          setNotice('This link does not contain a valid origin and destination. Enter the trip below.')
        }
        return
      }
      const result = buildTripRequest(draft)
      const effective = result.adjustedDeparture ? { ...draft, departure: result.adjustedDeparture } : draft
      useDraft.getState().replace(effective)
      setNotice(
        result.request && result.adjustedDeparture ? movedDepartureNotice(result.request, effective) : null,
      )
      if (result.request) run(result.request, draftSnapshot(effective), 'replace')
      else setNotice(`This trip link needs attention: ${result.errors.join(' ')}`)
    }
    if (!restored.current) {
      restored.current = true // StrictMode runs effects twice in development; plan once
      if (window.location.search) restore()
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [clear, run])

  /** The server keeps plans for an hour; when the heatmap reports expiry, re-plan once. */
  const replannedFor = useRef<string | null>(null)
  const onPlanExpired = useCallback(() => {
    if (plan && last.current && replannedFor.current !== plan.plan_id) {
      replannedFor.current = plan.plan_id
      run(last.current.request, last.current.draft, 'none')
    }
  }, [plan, run])

  return {
    plan,
    isPending,
    isError,
    error,
    notice,
    stale: Boolean(plan) && plannedKey !== null && plannedKey !== currentKey,
    submit,
    newTrip,
    onPlanExpired,
  }
}
