import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { RoutePlan } from '../../api/types'
import { riskSummary } from '../../lib/routes'
import { RouteCard } from './RouteCards'

const route: RoutePlan = {
  id: 'B',
  label: 'via I 25 / US 287',
  generated: true,
  geometry: [
    [-96.8, 32.78],
    [-104.99, 39.74],
  ],
  vertex_mi: [0, 843.7],
  distance_mi: 843.7,
  drive_time_s: 17 * 3600 + 42 * 60,
  stop_time_s: 10.5 * 3600,
  total_time_s: 28 * 3600 + 12 * 60,
  departure: '2026-12-12T08:00:00Z',
  arrival: '2026-12-13T12:12:00Z',
  miles_by_level: { low: 800, moderate: 20, high: 12.5, severe: 11.2, no_travel: 0, unknown: 0 },
  avg_risk: 0.123,
  max_level: 'severe',
  risk_segments: [
    { from_mi: 0, to_mi: 800, level: 'low' },
    { from_mi: 800, to_mi: 843.7, level: 'severe' },
  ],
  checkpoints: [],
  stops: [],
  frames: [],
}
const recommended: RoutePlan = {
  ...route,
  id: 'A',
  distance_mi: 820,
  drive_time_s: 16 * 3600 + 51 * 60,
  total_time_s: 27 * 3600 + 21 * 60,
}

describe('RouteCard', () => {
  it('shows metrics, differences from the recommended route and the risk ribbon', async () => {
    const onSelect = vi.fn()
    render(
      <RouteCard
        route={route}
        baseline={recommended}
        recommended={false}
        selected={false}
        arrivalTz="America/Denver"
        onSelect={onSelect}
      />,
    )
    expect(screen.getByText('Route B')).toBeInTheDocument()
    expect(screen.getByText('17h 42m')).toBeInTheDocument()
    expect(screen.getAllByText('+51m')).toHaveLength(2) // drive and total
    expect(screen.getByText('+24 mi')).toBeInTheDocument()
    expect(screen.getByText('Sun 05:12')).toBeInTheDocument() // arrival in destination time
    expect(
      screen.getByRole('img', { name: /Risk along route B: Moderate 20 mi · High 13 mi · Severe 11 mi/ }),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio'))
    expect(onSelect).toHaveBeenCalledOnce()
  })

  it('marks the recommended route and shows no deltas on it', () => {
    render(
      <RouteCard
        route={recommended}
        baseline={undefined}
        recommended
        selected
        arrivalTz="America/Denver"
        onSelect={() => {}}
      />,
    )
    expect(screen.getByText('Recommended')).toBeInTheDocument()
    expect(screen.queryByText(/^\+/)).toBeNull()
    expect(screen.getByRole('radio')).toHaveAttribute('aria-checked', 'true')
  })
})

describe('riskSummary', () => {
  it('says so when the route is Low all the way', () => {
    expect(
      riskSummary({ ...route, miles_by_level: { ...route.miles_by_level, moderate: 0, high: 0, severe: 0 } }),
    ).toBe('Low risk the whole way')
  })
})
