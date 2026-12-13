import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { Recommendation, TripPlan } from '../../api/types'
import { RecommendationBanner } from './RecommendationBanner'

const planWith = (status: Recommendation['status']) =>
  ({
    recommendation: {
      route_id: 'A',
      status,
      headline: 'Headline.',
      summary: '',
      ranking: ['A'],
      reasons: [],
    },
    warnings: [],
  }) as unknown as TripPlan

describe('RecommendationBanner', () => {
  it.each([
    ['ok', 'Recommended', 'banner--ok'],
    ['unverified', 'Best guess', 'banner--warn'],
    ['no_safe_route', 'No safe route', 'banner--danger'],
  ] as const)('shows %s as "%s"', (status, eyebrow, className) => {
    const { container } = render(<RecommendationBanner plan={planWith(status)} />)
    expect(screen.getByText(eyebrow)).toBeInTheDocument()
    expect(container.querySelector('.banner')).toHaveClass(className)
  })
})
