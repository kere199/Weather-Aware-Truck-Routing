import { create } from 'zustand'

import type { HeatVariable } from '../lib/risk'

/** The default slider range; longer trips extend it to their arrival (see `maxHour`). */
export const DEFAULT_TIMELINE_HOURS = 48

export interface FocusTarget {
  routeId: string
  checkpointIndex: number
}

interface UiState {
  selectedRouteId: string | null
  hoveredRouteId: string | null
  focus: FocusTarget | null
  /** Forecast playhead in hours after departure. Fractional while animating. */
  hour: number
  /** End of the timeline for the current plan. */
  maxHour: number
  playing: boolean
  variable: HeatVariable
  heatmapVisible: boolean
  precipitationEnabled: boolean
  windFlowEnabled: boolean
  selectRoute: (id: string) => void
  hoverRoute: (id: string | null) => void
  focusCheckpoint: (target: FocusTarget | null) => void
  setHour: (hour: number) => void
  setPlaying: (playing: boolean) => void
  setVariable: (variable: HeatVariable) => void
  setHeatmapVisible: (visible: boolean) => void
  setPrecipitationEnabled: (enabled: boolean) => void
  setWindFlowEnabled: (enabled: boolean) => void
  /** Fresh view for a new plan (select its recommended route), or `null` to clear. */
  resetForPlan: (recommendedRouteId: string | null, timelineHours?: number) => void
}

/** UI state lives outside React's tree so that scrubbing the forecast slider only re-renders
 * the components subscribed to `hour` (map overlay + slider), not the whole page. */
export const useUi = create<UiState>((set, get) => ({
  selectedRouteId: null,
  hoveredRouteId: null,
  focus: null,
  hour: 0,
  maxHour: DEFAULT_TIMELINE_HOURS,
  playing: false,
  variable: 'risk',
  heatmapVisible: true,
  precipitationEnabled: true,
  windFlowEnabled: true,
  selectRoute: (id) => set({ selectedRouteId: id, focus: null }),
  hoverRoute: (hoveredRouteId) => set({ hoveredRouteId }),
  focusCheckpoint: (focus) => set(focus ? { focus, selectedRouteId: focus.routeId } : { focus }),
  setHour: (hour) => set({ hour: Math.max(0, Math.min(get().maxHour, hour)) }),
  setPlaying: (playing) => set((s) => ({ playing, hour: playing ? s.hour : Math.round(s.hour) })),
  setVariable: (variable) => set({ variable }),
  setHeatmapVisible: (heatmapVisible) => set({ heatmapVisible }),
  setPrecipitationEnabled: (precipitationEnabled) => set({ precipitationEnabled }),
  setWindFlowEnabled: (windFlowEnabled) => set({ windFlowEnabled }),
  resetForPlan: (id, timelineHours = DEFAULT_TIMELINE_HOURS) =>
    set({
      selectedRouteId: id,
      hoveredRouteId: null,
      focus: null,
      hour: 0,
      maxHour: timelineHours,
      playing: false,
    }),
}))
